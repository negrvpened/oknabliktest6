# Сервер заявок компании «Блик»

Node.js API для приёма заявок с сайта и отправки уведомлений в MAX и на электронную почту.

## Render

- Root Directory: `server`
- Runtime: Node
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

## Переменные окружения

Добавьте в Render → Environment:

- `ALLOWED_ORIGIN` — `https://oknablik.ru` (при необходимости перечислите несколько origin через запятую)
- `MAX_BOT_TOKEN` — токен бота MAX
- `MAX_CHAT_ID` — числовой ID группы MAX
- `SMTP_HOST` — SMTP-сервер почты
- `SMTP_PORT` — обычно `465`
- `SMTP_SECURE` — `true`
- `SMTP_USER` — полный адрес почты-отправителя
- `SMTP_PASS` — пароль приложения почты
- `SMTP_FROM` — необязательно; адрес отправителя
- `REQUEST_EMAIL_TO` — адрес получателя заявок

Для Яндекс Почты обычно используется SMTP host `smtp.yandex.ru`. Для SMTP используйте пароль приложения, а не пароль от аккаунта.

## API

- `GET /health` — проверка работоспособности.
- `POST /api/requests` — JSON: `name`, `phone`, `service`, `address`, необязательное `comment`.

Токены и пароли не храните в GitHub. Задавайте их только в защищённых переменных окружения Render.

## Важно

После развёртывания нужно указать URL сервиса Render в форме сайта. До этого форма сайта продолжит работать по старому сценарию SMS.
