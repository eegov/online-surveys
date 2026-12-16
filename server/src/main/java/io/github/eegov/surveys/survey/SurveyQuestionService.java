package io.github.eegov.surveys.survey;

import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityNotFoundException;
import jakarta.persistence.LockModeType;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Вопросы с выбором одного и нескольких вариантов и их варианты ответа в черновике опроса: добавление,
 * изменение, удаление и перестановка.
 *
 * <p>Идентификатор автора передаёт вызывающий слой, которому он известен достоверно (например, из сессии
 * вошедшего пользователя); сервис ему доверяет и сам вход не проверяет. Опрос, вопрос и вариант другого
 * автора не отличаются от несуществующих: {@link SurveyContentNotFoundException}. Состав вопросов меняется
 * только у черновика: {@link SurveyContentLockedException}. У каждого вопроса с выбором остаётся хотя бы
 * один вариант ответа.
 *
 * <p>Позиции вопросов в опросе и вариантов в вопросе идут подряд с единицы. Изменяющие операции
 * блокируют строку опроса до конца транзакции, чтобы одновременные правки одного опроса не выдали
 * одинаковые позиции. Вопрос и вариант читаются только после блокировки: иначе правка, ждавшая
 * блокировку, записала бы позицию, которую успела поменять другая транзакция. Чужой опрос
 * не блокируется: автор сверяется до блокировки.
 */
@Service
@Transactional
public class SurveyQuestionService {

    /** Длина столбца {@code question.text} в миграции V1. */
    public static final int QUESTION_TEXT_MAX_LENGTH = 1000;

    /** Длина столбца {@code answer_option.text} в миграции V1. */
    public static final int OPTION_TEXT_MAX_LENGTH = 500;

    private static final String SURVEY = "Опрос";
    private static final String QUESTION = "Вопрос";
    private static final String OPTION = "Вариант ответа";

    private final QuestionRepository questions;
    private final AnswerOptionRepository options;
    private final EntityManager entityManager;

    public SurveyQuestionService(QuestionRepository questions, AnswerOptionRepository options,
            EntityManager entityManager) {
        this.questions = questions;
        this.options = options;
        this.entityManager = entityManager;
    }

    /** Вопросы черновика с вариантами в заданном автором порядке. */
    @Transactional(readOnly = true)
    public List<SurveyQuestion> list(Long authorId, Long surveyId) {
        ownDraft(authorId, surveyId, LockModeType.NONE);
        return questionsOf(surveyId);
    }

    /** Добавляет вопрос с вариантами в конец опроса. */
    public SurveyQuestion addQuestion(Long authorId, Long surveyId, QuestionType type, String text,
            List<String> optionTexts) {
        return addQuestion(authorId, surveyId, type, text, optionTexts, false);
    }

    public SurveyQuestion addQuestion(Long authorId, Long surveyId, QuestionType type, String text,
            List<String> optionTexts, Boolean allowOther) {
        return addQuestion(authorId, surveyId, new CreateQuestionRequest(type, text, optionTexts, allowOther, null));
    }

    /** Добавляет вопрос; отсутствующие {@code allowOther} и {@code required} означают {@code false}. */
    public SurveyQuestion addQuestion(Long authorId, Long surveyId, CreateQuestionRequest request) {
        QuestionType type = request.type();
        List<String> optionTexts = request.options();
        Boolean allowOther = request.allowOther();
        validateType(type, optionTexts, allowOther);
        String validText = validQuestionText(request.text());
        List<String> validOptions = type == QuestionType.TEXT ? List.of() : validOptionTexts(optionTexts);
        Survey survey = ownDraft(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE);

        List<Question> existing = questions.findBySurveyIdOrderByPositionAscIdAsc(surveyId);
        Question question = questions.save(new Question(survey, nextPosition(existing.size()), type, validText));
        question.setAllowOther(Boolean.TRUE.equals(allowOther));
        question.setRequired(Boolean.TRUE.equals(request.required()));
        List<AnswerOption> created = new ArrayList<>();
        for (String optionText : validOptions) {
            created.add(options.save(new AnswerOption(question, nextPosition(created.size()), optionText)));
        }
        questions.flush();
        return SurveyQuestion.of(question, created);
    }

    /** Меняет текст и тип вопроса; варианты ответа сохраняются. */
    public SurveyQuestion updateQuestion(Long authorId, Long questionId, QuestionType type, String text) {
        return updateQuestion(authorId, null, questionId, type, text);
    }

    /** Меняет текст и тип вопроса указанного черновика; варианты ответа сохраняются. */
    public SurveyQuestion updateQuestion(Long authorId, Long surveyId, Long questionId, QuestionType type,
            String text) {
        return updateQuestion(authorId, surveyId, questionId, new UpdateQuestionRequest(type, text, null, null, null));
    }

    public SurveyQuestion updateQuestion(Long authorId, Long surveyId, Long questionId, UpdateQuestionRequest request) {
        QuestionType type = request.type();
        List<String> optionTexts = request.options();
        Boolean allowOther = request.allowOther();
        validateType(type, optionTexts, allowOther);
        String validText = validQuestionText(request.text());
        Question question = ownQuestion(authorId, surveyId, questionId);
        if (type == QuestionType.TEXT) {
            if (question.getType() != type) {
                if (optionTexts == null) {
                    throw new InvalidQuestionException("Подтвердите удаление вариантов ответа");
                }
                options.deleteAll(options.findByQuestionIdOrderByPositionAscIdAsc(questionId));
                options.flush();
            }
            question.setAllowOther(false);
        } else {
            if (question.getType() == QuestionType.TEXT) {
                List<String> values = validOptionTexts(optionTexts);
                for (int i = 0; i < values.size(); i++) {
                    options.save(new AnswerOption(question, nextPosition(i), values.get(i)));
                }
            } else if (optionTexts != null) {
                throw new InvalidQuestionException("Изменяйте варианты ответа отдельно");
            }
            if (allowOther != null) {
                question.setAllowOther(allowOther);
            }
        }
        if (request.required() != null) {
            question.setRequired(request.required());
        }
        question.setType(type);
        question.setText(validText);
        questions.flush();
        return withOptions(question);
    }

    /** Удаляет вопрос; его варианты удаляет каскад базы данных, следующие вопросы сдвигаются вверх. */
    public void deleteQuestion(Long authorId, Long questionId) {
        deleteQuestion(authorId, null, questionId);
    }

    /** Удаляет вопрос указанного черновика; его варианты удаляет каскад базы данных. */
    public void deleteQuestion(Long authorId, Long surveyId, Long questionId) {
        Question question = ownQuestion(authorId, surveyId, questionId);
        Long ownerSurveyId = question.getSurvey().getId();

        questions.delete(question);
        questions.flush();
        renumberQuestions(questions.findBySurveyIdOrderByPositionAscIdAsc(ownerSurveyId));
        questions.flush();
    }

    /**
     * Задаёт новый порядок вопросов. Список должен содержать каждый вопрос опроса ровно один раз.
     */
    public List<SurveyQuestion> reorderQuestions(Long authorId, Long surveyId, List<Long> questionIds) {
        ownDraft(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE);
        List<Question> current = questions.findBySurveyIdOrderByPositionAscIdAsc(surveyId);

        renumberQuestions(inRequestedOrder(current, Question::getId, questionIds, "вопросы"));
        questions.flush();
        return questionsOf(surveyId);
    }

    /** Добавляет вариант в конец списка вариантов вопроса. */
    public SurveyQuestion addOption(Long authorId, Long questionId, String text) {
        return addOption(authorId, null, questionId, text);
    }

    /** Добавляет вариант в конец списка вариантов вопроса указанного черновика. */
    public SurveyQuestion addOption(Long authorId, Long surveyId, Long questionId, String text) {
        String validText = validOptionText(text);
        Question question = ownChoiceQuestion(authorId, surveyId, questionId);

        List<AnswerOption> current = options.findByQuestionIdOrderByPositionAscIdAsc(questionId);
        options.save(new AnswerOption(question, nextPosition(current.size()), validText));
        options.flush();
        return withOptions(question);
    }

    /** Меняет текст варианта. */
    public SurveyQuestion updateOption(Long authorId, Long optionId, String text) {
        return updateOption(authorId, null, null, optionId, text);
    }

    /** Меняет текст варианта указанного вопроса и черновика. */
    public SurveyQuestion updateOption(Long authorId, Long surveyId, Long questionId, Long optionId, String text) {
        String validText = validOptionText(text);
        AnswerOption option = ownOption(authorId, surveyId, questionId, optionId);

        option.setText(validText);
        options.flush();
        return withOptions(option.getQuestion());
    }

    /** Удаляет вариант, если он не последний у вопроса; следующие варианты сдвигаются вверх. */
    public SurveyQuestion deleteOption(Long authorId, Long optionId) {
        return deleteOption(authorId, null, null, optionId);
    }

    /** Удаляет вариант указанного вопроса и черновика, если он не последний у вопроса. */
    public SurveyQuestion deleteOption(Long authorId, Long surveyId, Long questionId, Long optionId) {
        AnswerOption option = ownOption(authorId, surveyId, questionId, optionId);
        Question question = option.getQuestion();
        List<AnswerOption> current = options.findByQuestionIdOrderByPositionAscIdAsc(question.getId());
        if (current.size() == 1) {
            throw new InvalidQuestionException("У вопроса должен остаться хотя бы один вариант ответа");
        }

        options.delete(option);
        options.flush();
        List<AnswerOption> rest = new ArrayList<>(current);
        rest.remove(option);
        renumberOptions(rest);
        options.flush();
        return withOptions(question);
    }

    /** Задаёт новый порядок вариантов. Список должен содержать каждый вариант вопроса ровно один раз. */
    public SurveyQuestion reorderOptions(Long authorId, Long questionId, List<Long> optionIds) {
        return reorderOptions(authorId, null, questionId, optionIds);
    }

    /** Задаёт новый порядок вариантов указанного вопроса и черновика. */
    public SurveyQuestion reorderOptions(Long authorId, Long surveyId, Long questionId, List<Long> optionIds) {
        Question question = ownChoiceQuestion(authorId, surveyId, questionId);
        List<AnswerOption> current = options.findByQuestionIdOrderByPositionAscIdAsc(questionId);

        renumberOptions(inRequestedOrder(current, AnswerOption::getId, optionIds, "варианты"));
        options.flush();
        return withOptions(question);
    }

    /**
     * Черновик автора. Чужой и несуществующий опрос дают одно и то же исключение. Идентификатор автора
     * читается из ссылки без загрузки пользователя. Автор опроса не меняется, поэтому сверяется до
     * блокировки; состояние перечитывается уже под блокировкой.
     */
    private Survey ownDraft(Long authorId, Long surveyId, LockModeType lock) {
        Survey survey = surveyId == null ? null : entityManager.find(Survey.class, surveyId);
        if (survey == null || !Objects.equals(survey.getAuthor().getId(), authorId)) {
            throw new SurveyContentNotFoundException(SURVEY, surveyId);
        }
        if (lock != LockModeType.NONE) {
            try {
                entityManager.refresh(survey, lock);
            } catch (EntityNotFoundException deletedMeanwhile) {
                throw new SurveyContentNotFoundException(SURVEY, surveyId);
            }
        }
        if (survey.getStatus() != SurveyStatus.DRAFT) {
            throw new SurveyContentLockedException(surveyId, survey.getStatus());
        }
        return survey;
    }

    /** Вопрос из черновика автора, прочитанный после блокировки опроса. */
    private Question ownQuestion(Long authorId, Long expectedSurveyId, Long questionId) {
        Long surveyId = questionId == null ? null : questions.findSurveyIdById(questionId).orElse(null);
        if (expectedSurveyId != null && !Objects.equals(expectedSurveyId, surveyId)) {
            throw new SurveyContentNotFoundException(QUESTION, questionId);
        }
        lockOwnDraft(authorId, surveyId, QUESTION, questionId);
        // Вопрос мог удалить тот, кто держал блокировку раньше.
        return questions.findById(questionId)
                .orElseThrow(() -> new SurveyContentNotFoundException(QUESTION, questionId));
    }

    /** Вопрос с выбором из черновика автора. */
    private Question ownChoiceQuestion(Long authorId, Long expectedSurveyId, Long questionId) {
        Question question = ownQuestion(authorId, expectedSurveyId, questionId);
        if (question.getType() == QuestionType.TEXT) {
            throw new InvalidQuestionException("У текстового вопроса нет вариантов ответа");
        }
        return question;
    }

    /**
     * Вариант из черновика автора, прочитанный после блокировки опроса: опрос берётся по цепочке
     * вариант, вопрос, опрос, затем сверяется автор и принадлежность указанному вопросу.
     */
    private AnswerOption ownOption(Long authorId, Long expectedSurveyId, Long expectedQuestionId, Long optionId) {
        Long surveyId = optionId == null ? null : options.findSurveyIdById(optionId).orElse(null);
        if (expectedSurveyId != null && !Objects.equals(expectedSurveyId, surveyId)) {
            throw new SurveyContentNotFoundException(OPTION, optionId);
        }
        lockOwnDraft(authorId, surveyId, OPTION, optionId);
        AnswerOption option = options.findById(optionId)
                .orElseThrow(() -> new SurveyContentNotFoundException(OPTION, optionId));
        if (expectedQuestionId != null && !Objects.equals(expectedQuestionId, option.getQuestion().getId())) {
            throw new SurveyContentNotFoundException(OPTION, optionId);
        }
        return option;
    }

    /** Блокирует черновик автора; если его нет или он чужой, сообщает об отсутствии самого элемента. */
    private void lockOwnDraft(Long authorId, Long surveyId, String kind, Long id) {
        if (surveyId == null) {
            throw new SurveyContentNotFoundException(kind, id);
        }
        try {
            ownDraft(authorId, surveyId, LockModeType.PESSIMISTIC_WRITE);
        } catch (SurveyContentNotFoundException foreign) {
            throw new SurveyContentNotFoundException(kind, id);
        }
    }

    private List<SurveyQuestion> questionsOf(Long surveyId) {
        Map<Long, List<AnswerOption>> byQuestion = options.findByQuestionSurveyIdOrderByPositionAscIdAsc(surveyId)
                .stream()
                .collect(Collectors.groupingBy(option -> option.getQuestion().getId()));
        return questions.findBySurveyIdOrderByPositionAscIdAsc(surveyId).stream()
                .map(question -> SurveyQuestion.of(question, byQuestion.getOrDefault(question.getId(), List.of())))
                .toList();
    }

    private SurveyQuestion withOptions(Question question) {
        return SurveyQuestion.of(question, options.findByQuestionIdOrderByPositionAscIdAsc(question.getId()));
    }

    /**
     * Элементы в порядке запрошенных идентификаторов. Запрос должен быть перестановкой текущих
     * элементов: без пропусков, повторов и чужих идентификаторов.
     */
    private static <T> List<T> inRequestedOrder(List<T> current, Function<T, Long> idOf, List<Long> requestedIds,
            String what) {
        Map<Long, T> byId = current.stream().collect(Collectors.toMap(idOf, Function.identity()));
        boolean permutation = requestedIds != null
                && requestedIds.size() == current.size()
                && byId.keySet().equals(new HashSet<>(requestedIds));
        if (!permutation) {
            throw new InvalidQuestionException("Новый порядок должен включать все " + what + " ровно один раз");
        }
        return requestedIds.stream().map(byId::get).toList();
    }

    private static void renumberQuestions(List<Question> ordered) {
        for (int i = 0; i < ordered.size(); i++) {
            ordered.get(i).setPosition(nextPosition(i));
        }
    }

    private static void renumberOptions(List<AnswerOption> ordered) {
        for (int i = 0; i < ordered.size(); i++) {
            ordered.get(i).setPosition(nextPosition(i));
        }
    }

    /** Позиция элемента, перед которым стоят {@code count} элементов; позиции начинаются с единицы. */
    private static int nextPosition(int count) {
        return count + 1;
    }

    private static void validateType(QuestionType type, List<String> optionTexts, Boolean allowOther) {
        if (type == null) {
            throw new InvalidQuestionException("Выберите тип вопроса");
        }
        if (type == QuestionType.TEXT && (Boolean.TRUE.equals(allowOther)
                || optionTexts != null && !optionTexts.isEmpty())) {
            throw new InvalidQuestionException("У текстового вопроса нет вариантов ответа");
        }
    }

    static String validQuestionText(String text) {
        return validText(text, QUESTION_TEXT_MAX_LENGTH, "Введите текст вопроса",
                "Текст вопроса должен быть не длиннее " + QUESTION_TEXT_MAX_LENGTH + " символов");
    }

    static String validOptionText(String text) {
        return validText(text, OPTION_TEXT_MAX_LENGTH, "Введите текст варианта ответа",
                "Текст варианта ответа должен быть не длиннее " + OPTION_TEXT_MAX_LENGTH + " символов");
    }

    static List<String> validOptionTexts(List<String> texts) {
        if (texts == null || texts.isEmpty()) {
            throw new InvalidQuestionException("Добавьте хотя бы один вариант ответа");
        }
        return texts.stream().map(SurveyQuestionService::validOptionText).toList();
    }

    /**
     * Текст без пробелов по краям, не пустой и не длиннее предела. Длина считается в символах Unicode,
     * как её считает PostgreSQL для {@code varchar(n)}.
     */
    private static String validText(String text, int maxLength, String emptyMessage, String tooLongMessage) {
        String trimmed = text == null ? "" : text.strip();
        if (trimmed.isEmpty()) {
            throw new InvalidQuestionException(emptyMessage);
        }
        if (trimmed.codePointCount(0, trimmed.length()) > maxLength) {
            throw new InvalidQuestionException(tooLongMessage);
        }
        return trimmed;
    }
}
