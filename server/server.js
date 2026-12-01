import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import nodemailer from "nodemailer";
import pg from "pg";

const { Pool } = pg;
const app = express();
app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(express.json({ limit: "20kb" }));

const allowedOrigins = (process.env.ALLOWED_ORIGIN || "")
  .split(",").map((value) => value.trim()).filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS, GET");
  }
  if (req.method === "OPTIONS") return res.sendStatus(origin && !allowedOrigins.includes(origin) ? 403 : 204);
  if (origin && allowedOrigins.length && !allowedOrigins.includes(origin)) {
    return res.status(403).json({ error: "Origin is not allowed" });
  }
  next();
});

const requestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Слишком много заявок. Попробуйте позже." }
});

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    })
  : null;

let databaseStatus = pool ? "connecting" : "not_configured";

async function initializeDatabase() {
  if (!pool) {
    console.log("DATABASE_URL is missing: database storage is disabled");
    return;
  }
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS website_requests (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        service TEXT NOT NULL,
        address TEXT NOT NULL,
        comment TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS max_messages (
        id BIGSERIAL PRIMARY KEY,
        chat_id TEXT,
        user_id TEXT,
        update_type TEXT,
        message_text TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query("CREATE INDEX IF NOT EXISTS max_messages_chat_created_idx ON max_messages (chat_id, created_at)");
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bot_requests (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        service TEXT NOT NULL,
        details TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bot_sessions (
        user_id TEXT PRIMARY KEY,
        selected_service TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    databaseStatus = "ready";
    console.log("Neon PostgreSQL connected; tables are ready");
  } catch (error) {
    databaseStatus = "error";
    console.error("Neon database initialization failed:", String(error));
  }
}

async function saveWebsiteRequest(data) {
  if (!pool || databaseStatus !== "ready") return;
  await pool.query(
    "INSERT INTO website_requests (name, phone, service, address, comment) VALUES ($1, $2, $3, $4, $5)",
    [data.name, data.phone, data.service, data.address, data.comment]
  );
}

async function saveMaxMessage({ chatId, userId, updateType, messageText }) {
  if (!pool || databaseStatus !== "ready") return;
  await pool.query(
    "INSERT INTO max_messages (chat_id, user_id, update_type, message_text) VALUES ($1, $2, $3, $4)",
    [chatId, userId, updateType, messageText]
  );
}

const SERVICE_CATEGORIES = {
  windows: { title: "Окна ПВХ", services: ["Замена уплотнителей", "Регулировка окон", "Ремонт или замена фурнитуры", "Замена ручек и замков", "Устранение продувания", "Ремонт москитных сеток", "Замена стеклопакета", "Отделка откосов"] },
  blinds: { title: "Жалюзи и рулонные шторы", services: ["Горизонтальные жалюзи", "Вертикальные жалюзи", "Рулонные шторы", "Рулонные шторы «День-ночь»", "Замер и подбор", "Изготовление и установка"] },
  doors: { title: "Двери", services: ["Металлические двери", "Межкомнатные двери", "Двери с терморазрывом"] },
  ceilings: { title: "Натяжные потолки", services: ["Классические потолки", "Световые линии", "Резные потолки", "Трековое освещение", "Многоуровневые потолки", "Фотопечать"] },
  siding: { title: "Сайдинг и утепление", services: ["Обшивка домов сайдингом", "Утепление фасадов", "Отделка дома под ключ"] },
  fences: { title: "Заборы", services: ["Забор из профлиста", "Изготовление забора", "Установка забора под ключ"] },
  ac: { title: "Кондиционеры", services: ["Продажа сплит-систем", "Монтаж кондиционера", "Чистка кондиционера", "Ремонт кондиционера", "Заправка кондиционера"] },
  partitions: { title: "Межкомнатные перегородки", services: ["Подбор перегородок", "Расчёт стоимости и заказ"] },
  extras: { title: "Другие услуги", services: ["Рольставни", "Москитные сетки", "Отделка откосов"] }
};

const MAIN_BUTTONS = [
  [{ type: "callback", text: "Окна ПВХ", payload: "category:windows" }],
  [{ type: "callback", text: "Жалюзи и рулонные шторы", payload: "category:blinds" }],
  [{ type: "callback", text: "Двери", payload: "category:doors" }],
  [{ type: "callback", text: "Натяжные потолки", payload: "category:ceilings" }],
  [{ type: "callback", text: "Сайдинг и утепление", payload: "category:siding" }],
  [{ type: "callback", text: "Заборы", payload: "category:fences" }],
  [{ type: "callback", text: "Кондиционеры", payload: "category:ac" }],
  [{ type: "callback", text: "Межкомнатные перегородки", payload: "category:partitions" }],
  [{ type: "callback", text: "Замер и консультация", payload: "service:direct:measure" }],
  [{ type: "callback", text: "Другие услуги", payload: "category:extras" }]
];

async function sendBotMessage(userId, messageText, buttons) {
  const token = process.env.MAX_BOT_TOKEN;
  if (!token || !userId) return;
  const body = { text: messageText };
  if (buttons?.length) {
    body.attachments = [{
      type: "inline_keyboard",
      payload: { buttons }
    }];
  }
  const response = await fetch("https://platform-api2.max.ru/messages?user_id=" +
    encodeURIComponent(String(userId)), {
    method: "POST",
    headers: { "Authorization": token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    throw new Error("MAX bot reply " + response.status + ": " + (await response.text()).slice(0, 300));
  }
}

async function showMainMenu(userId) {
  await sendBotMessage(userId,
    "Здравствуйте! Это компания «Блик». Выберите направление, которое вас интересует:",
    MAIN_BUTTONS);
}

async function showOtherCategories(userId) {
  await showMainMenu(userId);
}

async function showCategoryServices(userId, categoryId) {
  const category = SERVICE_CATEGORIES[categoryId];
  if (!category) return showOtherCategories(userId);
  const buttons = category.services.map((service, index) => [{
    type: "callback",
    text: service,
    payload: "service:other:" + categoryId + ":" + index
  }]);
  buttons.push([{ type: "callback", text: "← На главную", payload: "menu:home" }]);
  await sendBotMessage(userId, category.title + "\n\nВыберите нужную услугу:", buttons);
}

async function saveBotRequest(userId, service, details) {
  if (pool && databaseStatus === "ready") {
    await pool.query(
      "INSERT INTO bot_requests (user_id, service, details) VALUES ($1, $2, $3)",
      [String(userId), service, details]
    );
  }
  const message = [
    "Новая заявка из чат-бота «Блик»",
    "",
    "Направление: " + service,
    "Данные клиента:",
    details,
    "",
    "ID пользователя MAX: " + userId
  ].join("\n");
  const jobs = [];
  if (process.env.MAX_BOT_TOKEN && process.env.MAX_CHAT_ID) {
    jobs.push((async () => {
      const response = await fetch("https://platform-api2.max.ru/messages?chat_id=" +
        encodeURIComponent(process.env.MAX_CHAT_ID), {
        method: "POST",
        headers: { "Authorization": process.env.MAX_BOT_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ text: message }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error("MAX group API " + response.status + ": " + (await response.text()).slice(0, 300));
    })());
  }
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.REQUEST_EMAIL_TO) {
    jobs.push((async () => {
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 465),
        secure: process.env.SMTP_SECURE !== "false",
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: process.env.REQUEST_EMAIL_TO,
        subject: "Новая заявка из чат-бота «Блик»",
        text: message
      });
    })());
  }
  if (!jobs.length) throw new Error("MAX and email delivery are not configured");
  const results = await Promise.allSettled(jobs);
  if (!results.some((result) => result.status === "fulfilled")) {
    throw new Error("Could not deliver bot request to any notification channel");
  }
}

async function handleMaxUpdate(update) {
  if (update.update_type === "message_callback") {
    const callback = update.callback || {};
    const userId = callback.user?.user_id;
    const payload = String(callback.payload || "");
    if (!userId) return;
    if (payload === "menu:home") return showMainMenu(userId);
    if (payload === "menu:other") return showMainMenu(userId);
    if (payload === "menu:windows") {
      return sendBotMessage(userId, "Ремонт окон ПВХ\n\nНапишите, что требуется: замена уплотнителя, регулировка, ремонт фурнитуры, ручки и замки, устранение продувания, москитная сетка, стеклопакет или откосы.\n\nОпишите задачу следующим сообщением.");
    }
    if (payload === "menu:blinds") {
      return sendBotMessage(userId, "Жалюзи и рулонные шторы\n\nИзготовление на заказ, вертикальные и горизонтальные жалюзи, рулонные шторы, день-ночь, замер, подбор и установка.\n\nНапишите, что вас интересует.");
    }
    if (payload.startsWith("category:")) {
      return showCategoryServices(userId, payload.slice("category:".length));
    }
    if (payload === "service:direct:measure") {
      const service = "Замер и консультация";
      if (pool && databaseStatus === "ready") {
        await pool.query(
          "INSERT INTO bot_sessions (user_id, selected_service, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (user_id) DO UPDATE SET selected_service = EXCLUDED.selected_service, updated_at = NOW()",
          [String(userId), service]
        );
      }
      return sendBotMessage(userId,
        "Вы выбрали: " + service + ".\\n\\nЧтобы оформить заявку, одним сообщением напишите ваше имя, телефон, адрес и что именно нужно: замер, консультация или и то и другое. Укажите удобное время для связи.");
    }
    if (payload.startsWith("service:other:")) {
      const parts = payload.split(":");
      const category = SERVICE_CATEGORIES[parts[2]];
      const service = category?.services[Number(parts[3])];
      if (!service) return showOtherCategories(userId);
      if (pool && databaseStatus === "ready") {
        await pool.query(
          "INSERT INTO bot_sessions (user_id, selected_service, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (user_id) DO UPDATE SET selected_service = EXCLUDED.selected_service, updated_at = NOW()",
          [String(userId), service]
        );
      }
      return sendBotMessage(userId,
        "Вы выбрали: " + category.title + " — " + service + ".\n\nЧтобы оформить заявку, одним сообщением напишите ваше имя, телефон, адрес и подробнее опишите задачу. При необходимости укажите удобное время для звонка.");
    }
    return;
  }

  if (update.update_type === "bot_started") {
    const userId = update.user?.user_id;
    if (userId) await showMainMenu(userId);
    return;
  }

  if (update.update_type !== "message_created") return;
  const message = update.message || {};
  const sender = message.sender || {};
  const userId = sender.user_id;
  if (!userId || sender.is_bot) return;
  const text = String(message.body?.text || message.text || "").trim();
  if (!text) return;
  if (/^\/(start|menu)(?:\s|$)/i.test(text) || /^начать$/i.test(text)) {
    return showMainMenu(userId);
  }
  if (pool && databaseStatus === "ready") {
    const result = await pool.query("SELECT selected_service FROM bot_sessions WHERE user_id = $1", [String(userId)]);
    const service = result.rows[0]?.selected_service;
    if (service) {
      try {
        await saveBotRequest(userId, service, text);
        await pool.query("DELETE FROM bot_sessions WHERE user_id = $1", [String(userId)]);
        await sendBotMessage(userId, "Спасибо! Заявка принята и передана компании «Блик». Мы свяжемся с вами.");
      } catch (error) {
        console.error("Could not process MAX bot request:", String(error));
        await sendBotMessage(userId, "Не удалось передать заявку автоматически. Пожалуйста, попробуйте ещё раз позже или позвоните нам.");
      }
    } else {
      await showMainMenu(userId);
    }
  } else {
    await sendBotMessage(userId, "Сейчас оформление заявок временно недоступно. Пожалуйста, попробуйте позже.");
  }
}

app.get("/health", (_req, res) => res.json({
  ok: true,
  service: "blik-requests",
  database: databaseStatus
}));

// MAX sends chat events here. Keep the webhook secret in Render Environment.
app.post("/webhook", async (req, res) => {
  const expected = process.env.MAX_WEBHOOK_SECRET;
  const received = req.get("X-Max-Bot-Api-Secret");
  if (!expected || received !== expected) {
    return res.sendStatus(401);
  }
  const update = req.body || {};
  const message = update.message || {};
  const recipient = message.recipient || {};
  const sender = message.sender || update.callback?.user || update.user || {};
  const chatId = recipient.chat_id || update.chat_id || null;
  const userId = sender.user_id || sender.id || null;
  const messageText = typeof message.body?.text === "string"
    ? message.body.text
    : typeof message.text === "string" ? message.text : "";

  console.log("MAX_UPDATE", JSON.stringify({
    update_type: update.update_type,
    chat_id: chatId,
    chat_type: recipient.chat_type || null,
    timestamp: update.timestamp
  }));

  try {
    await saveMaxMessage({
      chatId: chatId == null ? null : String(chatId),
      userId: userId == null ? null : String(userId),
      updateType: update.update_type || null,
      messageText: messageText.slice(0, 4000) || String(update.callback?.payload || "")
    });
    await handleMaxUpdate(update);
  } catch (error) {
    console.error("Could not process MAX webhook update:", String(error));
  }
  return res.sendStatus(200);
});

app.post("/api/requests", requestLimiter, async (req, res) => {
  const { name, phone, service, address, comment = "" } = req.body || {};
  const clean = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
  const data = {
    name: clean(name, 100),
    phone: clean(phone, 40),
    service: clean(service, 120),
    address: clean(address, 250),
    comment: clean(comment, 1500)
  };

  if (!data.name || !data.phone || !data.address || !data.service) {
    return res.status(400).json({ error: "Заполните имя, телефон, услугу и адрес." });
  }
  if (!/[0-9+()\\-\\s]{6,40}/.test(data.phone)) {
    return res.status(400).json({ error: "Проверьте номер телефона." });
  }

  try {
    await saveWebsiteRequest(data);
  } catch (error) {
    // Database failure must not block delivery of an otherwise valid customer request.
    console.error("Could not save website request to Neon:", String(error));
  }

  const lines = [
    "Новая заявка с сайта «Блик»",
    "",
    "Имя: " + data.name,
    "Телефон: " + data.phone,
    "Услуга: " + data.service,
    "Адрес: " + data.address,
    "Комментарий: " + (data.comment || "не указан")
  ];
  const message = lines.join("\n");
  const jobs = [];

  if (process.env.MAX_BOT_TOKEN && process.env.MAX_CHAT_ID) {
    jobs.push((async () => {
      const response = await fetch("https://platform-api2.max.ru/messages?chat_id=" +
        encodeURIComponent(process.env.MAX_CHAT_ID), {
        method: "POST",
        headers: {
          "Authorization": process.env.MAX_BOT_TOKEN,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ text: message }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error("MAX API " + response.status + ": " + detail.slice(0, 300));
      }
    })());
  }

  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS &&
      process.env.REQUEST_EMAIL_TO) {
    jobs.push((async () => {
      const port = Number(process.env.SMTP_PORT || 465);
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: process.env.SMTP_SECURE !== "false",
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: process.env.REQUEST_EMAIL_TO,
        subject: "Новая заявка с сайта «Блик»",
        text: message
      });
    })());
  }

  if (!jobs.length) {
    return res.status(503).json({ error: "Каналы отправки ещё не настроены." });
  }

  const results = await Promise.allSettled(jobs);
  const succeeded = results.filter((item) => item.status === "fulfilled").length;
  if (succeeded === 0) {
    console.error("All notification channels failed:", results.map((item) =>
      item.status === "rejected" ? String(item.reason) : "ok"));
    return res.status(502).json({ error: "Не удалось отправить заявку. Попробуйте позже." });
  }

  if (succeeded !== jobs.length) {
    console.error("Partial notification failure:", results.map((item) =>
      item.status === "rejected" ? String(item.reason) : "ok"));
  }
  return res.status(200).json({ ok: true, delivered: succeeded, channels: jobs.length });
});

const port = Number(process.env.PORT || 10000);
app.listen(port, "0.0.0.0", async () => {
  console.log("Blik requests server listening on port " + port);
  await initializeDatabase();
  registerMaxWebhook();
});

async function registerMaxWebhook() {
  const token = process.env.MAX_BOT_TOKEN;
  const secret = process.env.MAX_WEBHOOK_SECRET;
  if (!token || !secret) {
    console.log("MAX webhook registration skipped: MAX_BOT_TOKEN or MAX_WEBHOOK_SECRET is missing");
    return;
  }
  try {
    const response = await fetch("https://platform-api2.max.ru/subscriptions", {
      method: "POST",
      headers: {
        "Authorization": token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        url: "https://blik-requests-api.onrender.com/webhook",
        update_types: ["message_created", "message_callback", "bot_started", "bot_added"],
        secret
      }),
      signal: AbortSignal.timeout(15000)
    });
    const result = await response.text();
    console.log("MAX webhook registration:", response.status, result.slice(0, 500));
  } catch (error) {
    console.error("MAX webhook registration failed:", String(error), "cause:", error?.cause?.code || "", error?.cause?.message || "");
  }
}
