# syntax=docker/dockerfile:1

# Образ сервера. Тесты при сборке образа не запускаются: они идут в CI (job test),
# а интеграционным тестам нужен Docker, которого внутри сборки нет.
FROM eclipse-temurin:21-jdk AS build
WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/root/.m2 ./mvnw -B -ntp -DskipTests package

FROM eclipse-temurin:21-jre-noble
WORKDIR /app
RUN groupadd --system app && useradd --system --gid app --no-create-home app
COPY --from=build /app/target/survey-server.jar app.jar
USER app
# В образе профиль prod: DB_URL, DB_USER и DB_PASSWORD передаются в окружение контейнера.
ENV SPRING_PROFILES_ACTIVE=prod
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
