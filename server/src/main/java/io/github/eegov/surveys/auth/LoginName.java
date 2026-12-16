package io.github.eegov.surveys.auth;

import jakarta.validation.Constraint;
import jakarta.validation.Payload;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** Общие ограничения нормализованного логина при регистрации и входе. */
@Target({ElementType.FIELD, ElementType.PARAMETER})
@Retention(RetentionPolicy.RUNTIME)
@Constraint(validatedBy = {})
@NotBlank(message = "Укажите логин")
@Pattern(regexp = "[^\\p{Cc}\\p{Cf}]*", message = "Уберите управляющие символы из логина")
@Size(max = LoginName.MAX_LENGTH, message = "Логин должен быть не длиннее 255 символов")
public @interface LoginName {
    /** Длина столбца users.login. */
    int MAX_LENGTH = 255;

    String message() default "Некорректный логин";

    Class<?>[] groups() default {};

    Class<? extends Payload>[] payload() default {};
}
