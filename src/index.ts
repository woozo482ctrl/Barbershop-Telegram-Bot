
import { Bot, webhookCallback, InlineKeyboard, Keyboard } from "grammy";

interface Env {
  BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ADMIN_IDS?: string;
  MASTER_ADMINS?: string;
  barbershop_db: D1Database;
}

interface Service {
  id: number;
  name: string;
  price: number | null;
  duration_minutes: number;
}

function moscowDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function weekday(dateString: string): number {
  return new Date(`${dateString}T12:00:00+03:00`).getUTCDay();
}

function formatDate(dateString: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "numeric",
    month: "long",
    weekday: "long",
  }).format(new Date(`${dateString}T12:00:00+03:00`));
}

function formatTime(timestamp: number): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp * 1000));
}

function toTimestamp(dateString: string, time: string): number {
  return Math.floor(
    new Date(`${dateString}T${time}:00+03:00`).getTime() / 1000
  );
}

function contactKeyboard() {
  return new Keyboard()
    .requestContact("Поделиться номером телефона")
    .resized()
    .oneTime();
}

async function offerSlot(
  env: Env,
  masterId: number,
  startAt: number,
  excludeTg: number
): Promise<void> {
  const db = env.barbershop_db;
  const now = Math.floor(Date.now() / 1000);
  if (startAt <= now + 600) return;

  const active = await db
    .prepare(
      "SELECT 1 AS x FROM waitlist_offers WHERE master_id = ? AND start_at = ? AND status = 'offered' AND expires_at > ?"
    )
    .bind(masterId, startAt, now)
    .first();
  if (active) return;

  const dateString = moscowDate(new Date(startAt * 1000));
  const cands = await db
    .prepare(
      `SELECT e.id AS entry_id, u.telegram_id, s.name AS service_name, s.duration_minutes
       FROM waitlist_entries e
       JOIN users u ON u.id = e.user_id
       JOIN services s ON s.id = e.service_id
       WHERE e.status = 'waiting' AND e.master_id = ? AND e.preferred_date = ?
         AND u.telegram_id != ?
         AND NOT EXISTS (
           SELECT 1 FROM waitlist_offers o
           WHERE o.entry_id = e.id AND o.start_at = ?
         )
       ORDER BY e.created_at, e.id
       LIMIT 20`
    )
    .bind(masterId, dateString, excludeTg, startAt)
    .all<{ entry_id: number; telegram_id: number; service_name: string; duration_minutes: number }>();

  for (const c of cands.results) {
    const endAt = startAt + c.duration_minutes * 60;
    const busy = await db
      .prepare(
        "SELECT 1 AS x FROM appointments WHERE master_id = ? AND status IN ('pending', 'confirmed') AND start_at < ? AND end_at > ?"
      )
      .bind(masterId, endAt, startAt)
      .first();
    if (busy) continue;

    const ins = await db
      .prepare(
        "INSERT OR IGNORE INTO waitlist_offers (entry_id, master_id, start_at, end_at, status, expires_at) VALUES (?, ?, ?, ?, 'offered', ?)"
      )
      .bind(c.entry_id, masterId, startAt, endAt, now + 600)
      .run();
    if (ins.meta.changes !== 1) continue;
    const offerId = ins.meta.last_row_id;

    const text =
      "\u{1f525} \u041e\u0441\u0432\u043e\u0431\u043e\u0434\u0438\u043b\u043e\u0441\u044c \u0432\u0440\u0435\u043c\u044f!\n\n\u041c\u0430\u0441\u0442\u0435\u0440: " + (await getMasterName(db, masterId)) + "\n\u0423\u0441\u043b\u0443\u0433\u0430: " + c.service_name +
      "\n\u0414\u0430\u0442\u0430: " + formatDate(dateString) +
      "\n\u0412\u0440\u0435\u043c\u044f: " + formatTime(startAt) +
      " \u041c\u0421\u041a\n\n\u0412\u044b \u0445\u043e\u0442\u0435\u043b\u0438 \u0437\u0430\u043f\u0438\u0441\u0430\u0442\u044c\u0441\u044f? \u0417\u0430\u0431\u0440\u0430\u0442\u044c \u0432\u0440\u0435\u043c\u044f? \u041d\u0430 \u043e\u0442\u0432\u0435\u0442 \u0434\u0430\u0451\u0442\u0441\u044f 10 \u043c\u0438\u043d\u0443\u0442.";
    let sent = false;
    try {
      const resp = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: c.telegram_id,
            text,
            reply_markup: {
              inline_keyboard: [
                [{ text: "\u{1f525} \u0417\u0430\u0431\u0440\u0430\u0442\u044c \u0432\u0440\u0435\u043c\u044f", callback_data: "wlyes:" + offerId }],
                [{ text: "\u041d\u0435 \u043f\u043e\u0434\u0445\u043e\u0434\u0438\u0442", callback_data: "wlno:" + offerId }],
              ],
            },
          }),
        }
      );
      const data = (await resp.json()) as { ok: boolean };
      sent = resp.ok && data.ok;
    } catch (error) {
      console.error("Offer send error:", error);
    }
    if (sent) return;
    await db
      .prepare("UPDATE waitlist_offers SET status = 'failed' WHERE id = ?")
      .bind(offerId)
      .run();
  }
}


async function notifyAdmins(env: Env, text: string, masterId?: number): Promise<void> {
  const ids = adminRecipients(env, masterId);
  for (const id of ids) {
    try {
      await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: Number(id), text }),
      });
    } catch (error) {
      console.error("Admin notify error:", id, error);
    }
  }
}


async function getMasterName(db: D1Database, id: number): Promise<string> {
  const row = await db
    .prepare("SELECT name FROM masters WHERE id = ?")
    .bind(id)
    .first<{ name: string }>();
  return row?.name ?? "";
}


function parseIds(v: string | undefined): number[] {
  return (v ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function parseMasterAdmins(v: string | undefined): { id: number; masterId: number }[] {
  const out: { id: number; masterId: number }[] = [];
  for (const part of (v ?? "").split(",")) {
    const [a, b] = part.split(":").map((s) => Number(s.trim()));
    if (Number.isFinite(a) && a > 0 && Number.isFinite(b) && b > 0) {
      out.push({ id: a, masterId: b });
    }
  }
  return out;
}

function adminScope(
  env: Env,
  id: number | undefined
): { ok: boolean; masterId: number | null } {
  if (!id) return { ok: false, masterId: null };
  if (parseIds(env.ADMIN_IDS).includes(id)) return { ok: true, masterId: null };
  const m = parseMasterAdmins(env.MASTER_ADMINS).find((x) => x.id === id);
  return m ? { ok: true, masterId: m.masterId } : { ok: false, masterId: null };
}

function adminRecipients(env: Env, masterId?: number): number[] {
  const all = parseIds(env.ADMIN_IDS);
  const mine =
    masterId === undefined
      ? []
      : parseMasterAdmins(env.MASTER_ADMINS)
          .filter((x) => x.masterId === masterId)
          .map((x) => x.id);
  return Array.from(new Set([...all, ...mine]));
}


export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "GET") {
      return new Response("Barbershop bot is running!");
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (!env.BOT_TOKEN) {
      return new Response("Bot token is not configured", { status: 500 });
    }

    if (!env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Webhook secret is not configured", { status: 500 });
    }

    const webhookSecret = request.headers.get(
      "X-Telegram-Bot-Api-Secret-Token"
    );

    if (webhookSecret !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }

    const telegramBot = new Bot(env.BOT_TOKEN);
    const db = env.barbershop_db;

    const mainMenu = new Keyboard().text("\u0417\u0430\u043f\u0438\u0441\u0430\u0442\u044c\u0441\u044f").text("\u041c\u043e\u0438 \u0437\u0430\u043f\u0438\u0441\u0438").resized().persistent();

    const sendServices = async (ctx: any) => {
      const result = await db
        .prepare(
          "SELECT id, name, price, duration_minutes FROM services WHERE is_active = 1 ORDER BY id"
        )
        .all<Service>();

      const keyboard = new InlineKeyboard();

      for (const service of result.results) {
        const price =
          service.price === null ? "\u0446\u0435\u043d\u0430 \u043f\u043e \u0437\u0430\u043f\u0440\u043e\u0441\u0443" : `${service.price} \u20bd`;

        keyboard
          .text(`${service.name} \u2014 ${price}`, `service:${service.id}`)
          .row();
      }

      await ctx.reply("\u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0443\u0441\u043b\u0443\u0433\u0443:", { reply_markup: keyboard });
    };

    telegramBot.command("start", async (ctx) => {
      await ctx.reply("\u0417\u0434\u0440\u0430\u0432\u0441\u0442\u0432\u0443\u0439\u0442\u0435! \u0414\u043e\u0431\u0440\u043e \u043f\u043e\u0436\u0430\u043b\u043e\u0432\u0430\u0442\u044c \u0432 \u043e\u043d\u043b\u0430\u0439\u043d-\u0437\u0430\u043f\u0438\u0441\u044c \u043a \u043c\u0430\u0441\u0442\u0435\u0440\u0443 \u042e\u0440\u0438\u044e.", { reply_markup: mainMenu });
      await sendServices(ctx);
    });

    telegramBot.hears("\u0417\u0430\u043f\u0438\u0441\u0430\u0442\u044c\u0441\u044f", async (ctx) => {
      await sendServices(ctx);
    });

    telegramBot.callbackQuery("show_services", async (ctx) => {
      const result = await db
        .prepare(
          "SELECT id, name, price, duration_minutes FROM services WHERE is_active = 1 ORDER BY id"
        )
        .all<Service>();

      const keyboard = new InlineKeyboard();

      for (const service of result.results) {
        const price =
          service.price === null
            ? "цена по запросу"
            : `${service.price} ₽`;

        keyboard
          .text(`${service.name} — ${price}`, `service:${service.id}`)
          .row();
      }

      await ctx.editMessageText("Выберите услугу:", {
        reply_markup: keyboard,
      });

      await ctx.answerCallbackQuery();
    });

    telegramBot.callbackQuery(/^service:(\d+)$/, async (ctx) => {
      const serviceId = Number(ctx.match[1]);
      const service = await db
        .prepare("SELECT id, name, price FROM services WHERE id = ? AND is_active = 1")
        .bind(serviceId)
        .first<{ id: number; name: string; price: number | null }>();
      if (!service) {
        await ctx.answerCallbackQuery({ text: "\u0423\u0441\u043b\u0443\u0433\u0430 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430", show_alert: true });
        return;
      }
      if (service.price === null) {
        await ctx.answerCallbackQuery({
          text: "\u0426\u0435\u043d\u0430 \u043f\u043e \u0437\u0430\u043f\u0440\u043e\u0441\u0443. \u0423\u0442\u043e\u0447\u043d\u0438\u0442\u0435 \u0435\u0451 \u0443 \u043c\u0430\u0441\u0442\u0435\u0440\u0430.",
          show_alert: true,
        });
        return;
      }
      const masters = await db
        .prepare(
          `SELECT m.id, m.name
           FROM masters m
           JOIN master_services ms ON ms.master_id = m.id
           WHERE ms.service_id = ? AND m.is_active = 1
           ORDER BY m.id`
        )
        .bind(serviceId)
        .all<{ id: number; name: string }>();
      if (masters.results.length === 0) {
        await ctx.answerCallbackQuery({ text: "\u041d\u0435\u0442 \u0434\u043e\u0441\u0442\u0443\u043f\u043d\u044b\u0445 \u043c\u0430\u0441\u0442\u0435\u0440\u043e\u0432.", show_alert: true });
        return;
      }
      const keyboard = new InlineKeyboard();
      for (const m of masters.results) {
        keyboard.text(m.name, `master:${serviceId}:${m.id}`).row();
      }
      await ctx.answerCallbackQuery();
      await ctx.reply(`\u0423\u0441\u043b\u0443\u0433\u0430: ${service.name}\n\n\u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u043c\u0430\u0441\u0442\u0435\u0440\u0430:`, { reply_markup: keyboard });
    });

    telegramBot.callbackQuery(/^master:(\d+):(\d+)$/, async (ctx) => {
      const masterId = Number(ctx.match[2]);
      const masterName = await getMasterName(db, masterId);
      const serviceId = Number(ctx.match[1]);

      const service = await db
        .prepare(
          "SELECT id, name, price, duration_minutes FROM services WHERE id = ? AND is_active = 1"
        )
        .bind(serviceId)
        .first<Service>();

      if (!service) {
        await ctx.answerCallbackQuery({
          text: "Услуга не найдена",
          show_alert: true,
        });
        return;
      }

      if (service.price === null) {
        await ctx.answerCallbackQuery({
          text: "Цена по запросу. Уточните её у мастера.",
          show_alert: true,
        });
        return;
      }

      await ctx.answerCallbackQuery();

      const keyboard = new InlineKeyboard();
      const today = new Date();

      const wdRows = await db
        .prepare("SELECT weekday FROM work_schedules WHERE master_id = ?")
        .bind(masterId)
        .all<{ weekday: number }>();
      const workDays = wdRows.results.map((r) => r.weekday);
      for (let offset = 0; offset < 14; offset++) {
        const date = new Date(today);
        date.setUTCDate(date.getUTCDate() + offset);

        const dateString = moscowDate(date);
        const day = weekday(dateString);

        if (workDays.includes(day) && dateString >= moscowDate(new Date())) {
          keyboard
            .text(formatDate(dateString), `date:${serviceId}:${dateString}:${masterId}`)
            .row();
        }
      }

      await ctx.reply(
        `Мастер: ${masterName}\nВы выбрали: ${service.name}\nЦена: ${service.price} ₽\n\nВыберите дату:`,
        { reply_markup: keyboard }
      );
    });

    telegramBot.callbackQuery(
      /^date:(\d+):(\d{4}-\d{2}-\d{2}):(\d+)$/,
      async (ctx) => {
        const serviceId = Number(ctx.match[1]);
        const dateString = ctx.match[2];

        const service = await db
          .prepare(
            "SELECT id, name, price, duration_minutes FROM services WHERE id = ? AND is_active = 1"
          )
          .bind(serviceId)
          .first<Service>();

        if (!service || service.price === null) {
          await ctx.answerCallbackQuery({
            text: "Услуга недоступна",
            show_alert: true,
          });
          return;
        }

        const masterId = Number(ctx.match[3]);
        const day = weekday(dateString);

        const schedule = await db
          .prepare(
            "SELECT start_time, end_time FROM work_schedules WHERE master_id = ? AND weekday = ?"
          )
          .bind(masterId, day)
          .first<{ start_time: string; end_time: string }>();

        if (!schedule) {
          await ctx.answerCallbackQuery();
          await ctx.reply("В этот день мастер не работает.");
          return;
        }

        const exception = await db
          .prepare(
            "SELECT is_day_off, start_time, end_time FROM schedule_exceptions WHERE master_id = ? AND exception_date = ?"
          )
          .bind(masterId, dateString)
          .first<{
            is_day_off: number;
            start_time: string | null;
            end_time: string | null;
          }>();

        if (exception?.is_day_off === 1) {
          await ctx.answerCallbackQuery();
          await ctx.reply("На эту дату мастер не работает.");
          return;
        }

        const startTime = exception?.start_time || schedule.start_time;
        const endTime = exception?.end_time || schedule.end_time;
        const workStart = toTimestamp(dateString, startTime);
        const workEnd = toTimestamp(dateString, endTime);
        const durationSeconds = service.duration_minutes * 60;
        const now = Math.floor(Date.now() / 1000);

        const appointments = await db
          .prepare(
            `SELECT start_at, end_at
             FROM appointments
             WHERE master_id = ?
               AND status IN ('pending', 'confirmed')
               AND start_at < ?
               AND end_at > ?`
          )
          .bind(masterId, workEnd, workStart)
          .all<{ start_at: number; end_at: number }>();

        const keyboard = new InlineKeyboard();
        let availableCount = 0;

        for (
          let slotStart = workStart;
          slotStart + durationSeconds <= workEnd;
          slotStart += 10 * 60
        ) {
          if (slotStart <= now) continue;

          const slotEnd = slotStart + durationSeconds;

          const occupied = appointments.results.some(
            (appointment) =>
              slotStart < appointment.end_at &&
              slotEnd > appointment.start_at
          );

          if (!occupied) {
            keyboard
              .text(formatTime(slotStart), `time:${serviceId}:${dateString}:${slotStart}:${masterId}`);

            availableCount++;

            if (availableCount % 3 === 0) keyboard.row();
          }
        }

        await ctx.answerCallbackQuery();

        if (availableCount === 0) {
          await ctx.reply(
            `\u041d\u0430 ${formatDate(dateString)} \u0441\u0432\u043e\u0431\u043e\u0434\u043d\u043e\u0433\u043e \u0432\u0440\u0435\u043c\u0435\u043d\u0438 \u043d\u0435\u0442.\n\n\u041c\u043e\u0436\u043d\u043e \u0432\u0441\u0442\u0430\u0442\u044c \u0432 \u043b\u0438\u0441\u0442 \u043e\u0436\u0438\u0434\u0430\u043d\u0438\u044f: \u0435\u0441\u043b\u0438 \u0432\u0440\u0435\u043c\u044f \u043e\u0441\u0432\u043e\u0431\u043e\u0434\u0438\u0442\u0441\u044f, \u044f \u043f\u0440\u0435\u0434\u043b\u043e\u0436\u0443 \u0435\u0433\u043e \u0432\u0430\u043c. \u0418\u043b\u0438 \u0432\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0434\u0440\u0443\u0433\u0443\u044e \u0434\u0430\u0442\u0443.`,
            {
              reply_markup: new InlineKeyboard().text(
                "\u0412\u0441\u0442\u0430\u0442\u044c \u0432 \u043b\u0438\u0441\u0442 \u043e\u0436\u0438\u0434\u0430\u043d\u0438\u044f",
                `wl:${serviceId}:${dateString}:${masterId}`
              ),
            }
          );
          return;
        }

        await ctx.reply(
          `Дата: ${formatDate(dateString)}\nУслуга: ${service.name}\nДлительность: ${service.duration_minutes} мин.\n\nДоступное время (МСК):`,
          { reply_markup: keyboard }
        );
      }
    );

    telegramBot.callbackQuery(
      /^time:(\d+):(\d{4}-\d{2}-\d{2}):(\d+)(?::(\d+))?$/,
      async (ctx) => {
        const serviceId = Number(ctx.match[1]);
        const dateString = ctx.match[2];
        const slotStart = Number(ctx.match[3]);
        const telegramId = ctx.from.id;

        const service = await db
          .prepare(
            "SELECT id, name, price, duration_minutes FROM services WHERE id = ? AND is_active = 1"
          )
          .bind(serviceId)
          .first<Service>();

        if (!service || service.price === null) {
          await ctx.answerCallbackQuery({
            text: "Услуга недоступна",
            show_alert: true,
          });
          return;
        }

        const masterId = Number(ctx.match[4] ?? 1);
        const slotEnd = slotStart + service.duration_minutes * 60;
        const now = Math.floor(Date.now() / 1000);

        if (slotStart <= now) {
          await ctx.answerCallbackQuery({
            text: "Это время уже прошло",
            show_alert: true,
          });
          return;
        }

        const schedule = await db
          .prepare(
            "SELECT start_time, end_time FROM work_schedules WHERE master_id = ? AND weekday = ?"
          )
          .bind(masterId, weekday(dateString))
          .first<{ start_time: string; end_time: string }>();

        if (!schedule) {
          await ctx.answerCallbackQuery({
            text: "Мастер в этот день не работает",
            show_alert: true,
          });
          return;
        }

        const exception = await db
          .prepare(
            "SELECT is_day_off, start_time, end_time FROM schedule_exceptions WHERE master_id = ? AND exception_date = ?"
          )
          .bind(masterId, dateString)
          .first<{
            is_day_off: number;
            start_time: string | null;
            end_time: string | null;
          }>();

        if (exception?.is_day_off === 1) {
          await ctx.answerCallbackQuery({
            text: "Мастер в этот день не работает",
            show_alert: true,
          });
          return;
        }

        const workStart = toTimestamp(
          dateString,
          exception?.start_time || schedule.start_time
        );
        const workEnd = toTimestamp(
          dateString,
          exception?.end_time || schedule.end_time
        );

        if (slotStart < workStart || slotEnd > workEnd) {
          await ctx.answerCallbackQuery({
            text: "Это время недоступно",
            show_alert: true,
          });
          return;
        }

        const conflict = await db
          .prepare(
            `SELECT id FROM appointments
             WHERE master_id = ?
               AND status IN ('pending', 'confirmed')
               AND start_at < ?
               AND end_at > ?
             LIMIT 1`
          )
          .bind(masterId, slotEnd, slotStart)
          .first();

        if (conflict) {
          await ctx.answerCallbackQuery({
            text: "Это время уже занято. Выберите другое.",
            show_alert: true,
          });
          return;
        }

        await db
          .prepare(
            `INSERT INTO booking_drafts
             (telegram_id, service_id, master_id, start_at, expires_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(telegram_id) DO UPDATE SET
               service_id = excluded.service_id,
               master_id = excluded.master_id,
               start_at = excluded.start_at,
               expires_at = excluded.expires_at,
               created_at = unixepoch()`
          )
          .bind(telegramId, serviceId, masterId, slotStart, now + 15 * 60)
          .run();

        await ctx.answerCallbackQuery();

        await ctx.reply(
          `Вы выбрали:\nУслуга: ${service.name}\nДата: ${formatDate(dateString)}\nВремя: ${formatTime(slotStart)} МСК\nЦена: ${service.price} ₽\n\nДля завершения записи поделитесь своим номером телефона кнопкой ниже. Выбор времени действует 15 минут.`,
          { reply_markup: contactKeyboard() }
        );
      }
    );

    telegramBot.on("message:contact", async (ctx) => {
      const contact = ctx.message.contact;
      const telegramId = ctx.from.id;

      if (!contact.user_id || contact.user_id !== telegramId) {
        await ctx.reply(
          "Пожалуйста, отправьте именно свой номер телефона через кнопку «Поделиться номером телефона»."
        );
        return;
      }

      const draft = await db
        .prepare(
          `SELECT service_id, master_id, start_at, expires_at
           FROM booking_drafts
           WHERE telegram_id = ?`
        )
        .bind(telegramId)
        .first<{
          service_id: number;
          master_id: number;
          start_at: number;
          expires_at: number;
        }>();

      if (!draft || draft.expires_at <= Math.floor(Date.now() / 1000)) {
        await db
          .prepare("DELETE FROM booking_drafts WHERE telegram_id = ?")
          .bind(telegramId)
          .run();

        await ctx.reply(
          "Время выбора истекло. Пожалуйста, начните запись заново командой /start.",
          { reply_markup: mainMenu }
        );
        return;
      }

      const service = await db
        .prepare(
          "SELECT id, name, price, duration_minutes FROM services WHERE id = ? AND is_active = 1"
        )
        .bind(draft.service_id)
        .first<Service>();

      if (!service || service.price === null) {
        await ctx.reply("Услуга больше недоступна. Начните запись заново: /start");
        return;
      }

      const startAt = draft.start_at;
      const endAt = startAt + service.duration_minutes * 60;

      try {
        await db
          .prepare(
            `INSERT INTO users (telegram_id, username, first_name, last_name, phone)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(telegram_id) DO UPDATE SET
               username = excluded.username,
               first_name = excluded.first_name,
               last_name = excluded.last_name,
               phone = excluded.phone`
          )
          .bind(
            telegramId,
            ctx.from.username ?? null,
            ctx.from.first_name ?? null,
            ctx.from.last_name ?? null,
            contact.phone_number
          )
          .run();

        const result = await db
          .prepare(
            `INSERT INTO appointments
             (user_id, master_id, service_id, start_at, end_at, status, price)
             SELECT u.id, ?, ?, ?, ?, 'confirmed', ?
             FROM users u
             JOIN booking_drafts d ON d.telegram_id = u.telegram_id
             WHERE u.telegram_id = ?
               AND d.service_id = ?
               AND d.master_id = ?
               AND d.start_at = ?
               AND d.expires_at > unixepoch()
               AND NOT EXISTS (
                 SELECT 1 FROM appointments a
                 WHERE a.master_id = ?
                   AND a.status IN ('pending', 'confirmed')
                   AND a.start_at < ?
                   AND a.end_at > ?
               )`
          )
          .bind(
            draft.master_id,
            service.id,
            startAt,
            endAt,
            service.price,
            telegramId,
            service.id,
            draft.master_id,
            startAt,
            draft.master_id,
            endAt,
            startAt
          )
          .run();

        if (!result.meta.changes || result.meta.changes !== 1) {
          await ctx.reply(
            "К сожалению, это время уже занято или срок выбора истёк. Пожалуйста, начните запись заново: /start",
            { reply_markup: mainMenu }
          );
          return;
        }

        await db
          .prepare("DELETE FROM booking_drafts WHERE telegram_id = ?")
          .bind(telegramId)
          .run();

        const appointmentId = result.meta.last_row_id;
        const nowTs = Math.floor(Date.now() / 1000);
        const remindAt = Math.max(startAt - 7200, nowTs);
        if (typeof appointmentId === "number" && startAt - nowTs > 900) {
          try {
            await db
              .prepare(
                "INSERT OR IGNORE INTO reminder_jobs (appointment_id, remind_at, status) VALUES (?, ?, 'pending')"
              )
              .bind(appointmentId, remindAt)
              .run();
          } catch (error) {
            console.error("Could not create reminder:", error);
          }
        }
        try {
          await notifyAdmins(
            env,
            "\u{1f195} \u041d\u043e\u0432\u0430\u044f \u0437\u0430\u043f\u0438\u0441\u044c\n\n\u041c\u0430\u0441\u0442\u0435\u0440: " + (await getMasterName(db, draft.master_id)) + "\n\u0423\u0441\u043b\u0443\u0433\u0430: " + service.name +
              "\n\u0414\u0430\u0442\u0430: " + formatDate(moscowDate(new Date(startAt * 1000))) +
              "\n\u0412\u0440\u0435\u043c\u044f: " + formatTime(startAt) + " \u041c\u0421\u041a" +
              "\n\u041a\u043b\u0438\u0435\u043d\u0442: " + ([ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || "\u0411\u0435\u0437 \u0438\u043c\u0435\u043d\u0438") +
              (ctx.from?.username ? " (@" + ctx.from.username + ")" : "") +
              "\n\u0422\u0435\u043b\u0435\u0444\u043e\u043d: " + contact.phone_number,
              draft.master_id
          );
        } catch (error) {
          console.error("Admin notify (booking) error:", error);
        }

        const masterName = await getMasterName(db, draft.master_id);
        await ctx.reply(
          `Запись успешно создана!\n\nМастер: ${masterName}\nУслуга: ${service.name}\nДата: ${formatDate(moscowDate(new Date(startAt * 1000)))}\nВремя: ${formatTime(startAt)} МСК\nЦена: ${service.price} ₽\nТелефон: ${contact.phone_number}\n\nЖдём вас!`,
          { reply_markup: mainMenu }
        );
      } catch (error) {
        console.error("Booking error:", error);

        await ctx.reply(
          "Не удалось создать запись: выбранное время могло только что занять другое лицо. Пожалуйста, выберите другое время командой /start.",
          { reply_markup: mainMenu }
        );
      }
    });

    telegramBot.callbackQuery(/^attend:(\d+)$/, async (ctx) => {
      const apptId = Number(ctx.match[1]);
      const tgId = ctx.from?.id ?? 0;
      const appt = await db
        .prepare(
          `SELECT a.id FROM appointments a
           JOIN users u ON u.id = a.user_id
           WHERE a.id = ? AND u.telegram_id = ?
             AND a.status IN ('pending', 'confirmed')
             AND a.start_at > unixepoch()`
        )
        .bind(apptId, tgId)
        .first<{ id: number }>();
      if (!appt) {
        await ctx.answerCallbackQuery({ text: "\u0417\u0430\u043f\u0438\u0441\u044c \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430 \u0438\u043b\u0438 \u0443\u0436\u0435 \u043d\u0435\u0430\u043a\u0442\u0443\u0430\u043b\u044c\u043d\u0430.", show_alert: true });
        return;
      }
      await db
        .prepare(
          "INSERT INTO audit_log (action, entity_type, entity_id, details) VALUES ('client_confirmed', 'appointment', ?, ?)"
        )
        .bind(apptId, String(tgId))
        .run();
      await ctx.answerCallbackQuery({ text: "\u0421\u043f\u0430\u0441\u0438\u0431\u043e! \u0416\u0434\u0451\u043c \u0432\u0430\u0441." });
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
      } catch (error) {
        console.error("attend markup error:", error);
      }
    });

    telegramBot.callbackQuery(/^cancel:(\d+)$/, async (ctx) => {
      const apptId = Number(ctx.match[1]);
      await ctx.answerCallbackQuery();
      await ctx.reply("\u0422\u043e\u0447\u043d\u043e \u043e\u0442\u043c\u0435\u043d\u0438\u0442\u044c \u0437\u0430\u043f\u0438\u0441\u044c?", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "\u0414\u0430, \u043e\u0442\u043c\u0435\u043d\u0438\u0442\u044c", callback_data: "cancelyes:" + apptId }],
            [{ text: "\u041d\u0435\u0442, \u043e\u0441\u0442\u0430\u0432\u0438\u0442\u044c", callback_data: "cancelno:" + apptId }],
          ],
        },
      });
    });

    telegramBot.callbackQuery(/^cancelno:(\d+)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      await ctx.editMessageText("\u0425\u043e\u0440\u043e\u0448\u043e, \u0437\u0430\u043f\u0438\u0441\u044c \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0430.");
    });

    telegramBot.callbackQuery(/^cancelyes:(\d+)$/, async (ctx) => {
      const apptId = Number(ctx.match[1]);
      const tgId = ctx.from?.id ?? 0;
      const res = await db
        .prepare(
          `UPDATE appointments SET status = 'cancelled', updated_at = unixepoch()
           WHERE id = ?
             AND status IN ('pending', 'confirmed')
             AND start_at > unixepoch()
             AND user_id = (SELECT id FROM users WHERE telegram_id = ?)`
        )
        .bind(apptId, tgId)
        .run();
      if (res.meta.changes !== 1) {
        await ctx.answerCallbackQuery({ text: "\u0417\u0430\u043f\u0438\u0441\u044c \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430 \u0438\u043b\u0438 \u0443\u0436\u0435 \u043d\u0435\u0430\u043a\u0442\u0443\u0430\u043b\u044c\u043d\u0430.", show_alert: true });
        return;
      }
      await db
        .prepare(
          "INSERT INTO audit_log (action, entity_type, entity_id, details) VALUES ('client_cancelled', 'appointment', ?, ?)"
        )
        .bind(apptId, String(tgId))
        .run();
      try {
        const freed = await db
          .prepare("SELECT master_id, start_at FROM appointments WHERE id = ?")
          .bind(apptId)
          .first<{ master_id: number; start_at: number }>();
        if (freed) await offerSlot(env, freed.master_id, freed.start_at, tgId);
      } catch (error) {
        console.error("Waitlist offer error:", error);
      }
      try {
        const info = await db
          .prepare(
            `SELECT a.master_id, a.start_at, s.name || ' (' || (SELECT name FROM masters WHERE id = a.master_id) || ')' AS service_name, u.first_name, u.last_name, u.username, u.phone
             FROM appointments a
             JOIN users u ON u.id = a.user_id
             JOIN services s ON s.id = a.service_id
             WHERE a.id = ?`
          )
          .bind(apptId)
          .first<{
            master_id: number; start_at: number; service_name: string; first_name: string | null;
            last_name: string | null; username: string | null; phone: string | null;
          }>();
        if (info) {
          await notifyAdmins(
            env,
            "\u274c \u041a\u043b\u0438\u0435\u043d\u0442 \u043e\u0442\u043c\u0435\u043d\u0438\u043b \u0437\u0430\u043f\u0438\u0441\u044c\n\n\u0423\u0441\u043b\u0443\u0433\u0430: " + info.service_name +
              "\n\u0414\u0430\u0442\u0430: " + formatDate(moscowDate(new Date(info.start_at * 1000))) +
              "\n\u0412\u0440\u0435\u043c\u044f: " + formatTime(info.start_at) + " \u041c\u0421\u041a" +
              "\n\u041a\u043b\u0438\u0435\u043d\u0442: " + ([info.first_name, info.last_name].filter(Boolean).join(" ") || "\u0411\u0435\u0437 \u0438\u043c\u0435\u043d\u0438") +
              (info.username ? " (@" + info.username + ")" : "") +
              (info.phone ? "\n\u0422\u0435\u043b\u0435\u0444\u043e\u043d: " + info.phone : ""),
              info.master_id
          );
        }
      } catch (error) {
        console.error("Admin notify (cancel) error:", error);
      }
      await ctx.answerCallbackQuery();
      await ctx.editMessageText("\u0417\u0430\u043f\u0438\u0441\u044c \u043e\u0442\u043c\u0435\u043d\u0435\u043d\u0430. \u0412\u0440\u0435\u043c\u044f \u043e\u0441\u0432\u043e\u0431\u043e\u0436\u0434\u0435\u043d\u043e.");
    });

    telegramBot.callbackQuery(/^wl:(\d+):(\d{4}-\d{2}-\d{2}):(\d+)$/, async (ctx) => {
      const serviceId = Number(ctx.match[1]);
      const dateString = ctx.match[2];
      const from = ctx.from;
      if (!from) {
        await ctx.answerCallbackQuery();
        return;
      }
      const service = await db
        .prepare("SELECT id, name, price FROM services WHERE id = ? AND is_active = 1")
        .bind(serviceId)
        .first<{ id: number; name: string; price: number | null }>();
      if (!service || service.price === null || dateString < moscowDate(new Date())) {
        await ctx.answerCallbackQuery({ text: "\u0423\u0441\u043b\u0443\u0433\u0430 \u0438\u043b\u0438 \u0434\u0430\u0442\u0430 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u044b.", show_alert: true });
        return;
      }
      await db
        .prepare(
          "INSERT INTO users (telegram_id, username, first_name, last_name) VALUES (?, ?, ?, ?) ON CONFLICT(telegram_id) DO NOTHING"
        )
        .bind(from.id, from.username ?? null, from.first_name ?? null, from.last_name ?? null)
        .run();
      const user = await db
        .prepare("SELECT id FROM users WHERE telegram_id = ?")
        .bind(from.id)
        .first<{ id: number }>();
      if (!user) {
        await ctx.answerCallbackQuery({ text: "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0441\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c \u0437\u0430\u044f\u0432\u043a\u0443.", show_alert: true });
        return;
      }
      const exists = await db
        .prepare(
          "SELECT id FROM waitlist_entries WHERE user_id = ? AND service_id = ? AND preferred_date = ? AND status = 'waiting' AND master_id = ?"
        )
        .bind(user.id, serviceId, dateString, Number(ctx.match[3]))
        .first();
      if (!exists) {
        await db
          .prepare(
            "INSERT INTO waitlist_entries (user_id, master_id, service_id, preferred_date, status) VALUES (?, ?, ?, ?, 'waiting')"
          )
          .bind(user.id, Number(ctx.match[3]), serviceId, dateString)
          .run();
      }
      await ctx.answerCallbackQuery();
      await ctx.reply(
        `\u0412\u044b \u0432 \u043b\u0438\u0441\u0442\u0435 \u043e\u0436\u0438\u0434\u0430\u043d\u0438\u044f: ${service.name}, ${formatDate(dateString)} (${await getMasterName(db, Number(ctx.match[3]))}).\n\n\u0415\u0441\u043b\u0438 \u0432\u0440\u0435\u043c\u044f \u043e\u0441\u0432\u043e\u0431\u043e\u0434\u0438\u0442\u0441\u044f, \u044f \u043f\u0440\u0438\u0448\u043b\u044e \u043f\u0440\u0435\u0434\u043b\u043e\u0436\u0435\u043d\u0438\u0435. \u041d\u0430 \u043e\u0442\u0432\u0435\u0442 \u0431\u0443\u0434\u0435\u0442 10 \u043c\u0438\u043d\u0443\u0442.`
      );
    });

    telegramBot.callbackQuery(/^wlyes:(\d+)$/, async (ctx) => {
      const offerId = Number(ctx.match[1]);
      const tgId = ctx.from?.id ?? 0;
      const now = Math.floor(Date.now() / 1000);
      const offer = await db
        .prepare(
          `SELECT o.id, o.entry_id, o.master_id, o.start_at, e.user_id, e.service_id,
                  s.name AS service_name, s.price, s.duration_minutes, (SELECT name FROM masters WHERE id = o.master_id) AS master_name
           FROM waitlist_offers o
           JOIN waitlist_entries e ON e.id = o.entry_id
           JOIN users u ON u.id = e.user_id
           JOIN services s ON s.id = e.service_id
           WHERE o.id = ? AND u.telegram_id = ? AND o.status = 'offered' AND o.expires_at > ?`
        )
        .bind(offerId, tgId, now)
        .first<{
          id: number; entry_id: number; master_id: number; start_at: number;
          user_id: number; service_id: number; service_name: string; master_name: string | null;
          price: number | null; duration_minutes: number;
        }>();
      if (!offer || offer.price === null) {
        await ctx.answerCallbackQuery({ text: "\u041f\u0440\u0435\u0434\u043b\u043e\u0436\u0435\u043d\u0438\u0435 \u0443\u0436\u0435 \u043d\u0435\u0430\u043a\u0442\u0443\u0430\u043b\u044c\u043d\u043e.", show_alert: true });
        return;
      }
      const endAt = offer.start_at + offer.duration_minutes * 60;
      try {
        const ins = await db
          .prepare(
            "INSERT INTO appointments (user_id, master_id, service_id, start_at, end_at, status, price) VALUES (?, ?, ?, ?, ?, 'confirmed', ?)"
          )
          .bind(offer.user_id, offer.master_id, offer.service_id, offer.start_at, endAt, offer.price)
          .run();
        await db
          .prepare("UPDATE waitlist_offers SET status = 'accepted' WHERE id = ?")
          .bind(offer.id)
          .run();
        await db
          .prepare("UPDATE waitlist_entries SET status = 'fulfilled' WHERE id = ?")
          .bind(offer.entry_id)
          .run();
        const appointmentId = ins.meta.last_row_id;
        const remindAt = Math.max(offer.start_at - 7200, now);
        if (typeof appointmentId === "number" && offer.start_at - now > 900) {
          await db
            .prepare(
              "INSERT OR IGNORE INTO reminder_jobs (appointment_id, remind_at, status) VALUES (?, ?, 'pending')"
            )
            .bind(appointmentId, remindAt)
            .run();
        }
      } catch (error) {
        console.error("Waitlist booking error:", error);
        await db
          .prepare("UPDATE waitlist_offers SET status = 'missed' WHERE id = ? AND status = 'offered'")
          .bind(offer.id)
          .run();
        await ctx.answerCallbackQuery({ text: "\u041a \u0441\u043e\u0436\u0430\u043b\u0435\u043d\u0438\u044e, \u0432\u0440\u0435\u043c\u044f \u0443\u0436\u0435 \u0437\u0430\u043d\u044f\u0442\u043e.", show_alert: true });
        return;
      }
      try {
        await notifyAdmins(
          env,
          "\u{1f195} \u041d\u043e\u0432\u0430\u044f \u0437\u0430\u043f\u0438\u0441\u044c (\u0438\u0437 \u043b\u0438\u0441\u0442\u0430 \u043e\u0436\u0438\u0434\u0430\u043d\u0438\u044f)\n\n\u041c\u0430\u0441\u0442\u0435\u0440: " + (offer.master_name ?? "") + "\n\u0423\u0441\u043b\u0443\u0433\u0430: " + offer.service_name +
            "\n\u0414\u0430\u0442\u0430: " + formatDate(moscowDate(new Date(offer.start_at * 1000))) +
            "\n\u0412\u0440\u0435\u043c\u044f: " + formatTime(offer.start_at) + " \u041c\u0421\u041a" +
            "\n\u041a\u043b\u0438\u0435\u043d\u0442: " + ([ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || "\u0411\u0435\u0437 \u0438\u043c\u0435\u043d\u0438") +
            (ctx.from?.username ? " (@" + ctx.from.username + ")" : ""),
            offer.master_id
        );
      } catch (error) {
        console.error("Admin notify (waitlist) error:", error);
      }
      await ctx.answerCallbackQuery();
      await ctx.editMessageText(
        `\u0417\u0430\u043f\u0438\u0441\u044c \u0441\u043e\u0437\u0434\u0430\u043d\u0430!\n\n\u041c\u0430\u0441\u0442\u0435\u0440: ${offer.master_name ?? ""}\n\u0423\u0441\u043b\u0443\u0433\u0430: ${offer.service_name}\n\u0414\u0430\u0442\u0430: ${formatDate(moscowDate(new Date(offer.start_at * 1000)))}\n\u0412\u0440\u0435\u043c\u044f: ${formatTime(offer.start_at)} \u041c\u0421\u041a\n\n\u0416\u0434\u0451\u043c \u0432\u0430\u0441!`
      );
    });

    telegramBot.callbackQuery(/^wlno:(\d+)$/, async (ctx) => {
      const offerId = Number(ctx.match[1]);
      const tgId = ctx.from?.id ?? 0;
      const offer = await db
        .prepare(
          `SELECT o.id, o.master_id, o.start_at
           FROM waitlist_offers o
           JOIN waitlist_entries e ON e.id = o.entry_id
           JOIN users u ON u.id = e.user_id
           WHERE o.id = ? AND u.telegram_id = ? AND o.status = 'offered'`
        )
        .bind(offerId, tgId)
        .first<{ id: number; master_id: number; start_at: number }>();
      if (!offer) {
        await ctx.answerCallbackQuery();
        return;
      }
      await db
        .prepare("UPDATE waitlist_offers SET status = 'declined' WHERE id = ?")
        .bind(offer.id)
        .run();
      await ctx.answerCallbackQuery();
      await ctx.editMessageText("\u0425\u043e\u0440\u043e\u0448\u043e, \u043f\u0440\u0435\u0434\u043b\u043e\u0436\u0435\u043d\u0438\u0435 \u043e\u0442\u043a\u043b\u043e\u043d\u0435\u043d\u043e.");
      try {
        await offerSlot(env, offer.master_id, offer.start_at, 0);
      } catch (error) {
        console.error("Next offer error:", error);
      }
    });

    telegramBot.hears("\u041c\u043e\u0438 \u0437\u0430\u043f\u0438\u0441\u0438", async (ctx) => {
      const tgId = ctx.from?.id ?? 0;
      const rows = await db
        .prepare(
          `SELECT a.id, a.start_at, a.price, s.name AS service_name, (SELECT name FROM masters WHERE id = a.master_id) AS master_name
           FROM appointments a
           JOIN users u ON u.id = a.user_id
           JOIN services s ON s.id = a.service_id
           WHERE u.telegram_id = ?
             AND a.status IN ('pending', 'confirmed')
             AND a.start_at > unixepoch()
           ORDER BY a.start_at
           LIMIT 5`
        )
        .bind(tgId)
        .all<{ id: number; start_at: number; price: number; service_name: string; master_name: string | null }>();

      if (rows.results.length === 0) {
        await ctx.reply("\u0423 \u0432\u0430\u0441 \u043d\u0435\u0442 \u043f\u0440\u0435\u0434\u0441\u0442\u043e\u044f\u0449\u0438\u0445 \u0437\u0430\u043f\u0438\u0441\u0435\u0439. \u041d\u0430\u0436\u043c\u0438\u0442\u0435 \u00ab\u0417\u0430\u043f\u0438\u0441\u0430\u0442\u044c\u0441\u044f\u00bb, \u0447\u0442\u043e\u0431\u044b \u0432\u044b\u0431\u0440\u0430\u0442\u044c \u0432\u0440\u0435\u043c\u044f.");
        return;
      }

      for (const a of rows.results) {
        await ctx.reply(
          `\u0412\u0430\u0448\u0430 \u0437\u0430\u043f\u0438\u0441\u044c\n\n\u041c\u0430\u0441\u0442\u0435\u0440: ${a.master_name ?? ""}\n\u0423\u0441\u043b\u0443\u0433\u0430: ${a.service_name}\n\u0414\u0430\u0442\u0430: ${formatDate(moscowDate(new Date(a.start_at * 1000)))}\n\u0412\u0440\u0435\u043c\u044f: ${formatTime(a.start_at)} \u041c\u0421\u041a\n\u0426\u0435\u043d\u0430: ${a.price} \u20bd`,
          {
            reply_markup: new InlineKeyboard().text(
              "\u274c \u041e\u0442\u043c\u0435\u043d\u0438\u0442\u044c \u0437\u0430\u043f\u0438\u0441\u044c",
              "cancel:" + a.id).text("\u{1f504} \u041f\u0435\u0440\u0435\u043d\u0435\u0441\u0442\u0438", "rs:" + a.id
            ),
          }
        );
      }
    });

    const isAdmin = (id: number | undefined): boolean => adminScope(env, id).ok;

    const adminKeyboard = new InlineKeyboard()
      .text("\u0421\u0435\u0433\u043e\u0434\u043d\u044f", "adm:today")
      .text("\u0417\u0430\u0432\u0442\u0440\u0430", "adm:tomorrow")
      .row()
      .text("\u041d\u0435\u0434\u0435\u043b\u044f", "adm:week");

    telegramBot.command("admin", async (ctx) => {
      if (!isAdmin(ctx.from?.id)) {
        await ctx.reply("\u041a\u043e\u043c\u0430\u043d\u0434\u0430 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0430.");
        return;
      }
      await ctx.reply("\u041f\u0430\u043d\u0435\u043b\u044c \u043c\u0430\u0441\u0442\u0435\u0440\u0430. \u0427\u0442\u043e \u043f\u043e\u043a\u0430\u0437\u0430\u0442\u044c?", { reply_markup: adminKeyboard });
    });

    telegramBot.callbackQuery(/^adm:(today|tomorrow|week)$/, async (ctx) => {
      if (!isAdmin(ctx.from?.id)) {
        await ctx.answerCallbackQuery({ text: "\u041d\u0435\u0442 \u0434\u043e\u0441\u0442\u0443\u043f\u0430.", show_alert: true });
        return;
      }
      const kind = ctx.match[1];
      const scope = adminScope(env, ctx.from?.id).masterId ?? 0;
      const startDate =
        kind === "tomorrow"
          ? moscowDate(new Date(Date.now() + 86400000))
          : moscowDate(new Date());
      const days = kind === "week" ? 7 : 1;
      const from = Date.parse(startDate + "T00:00:00+03:00") / 1000;
      const to = from + days * 86400;

      const rows = await db
        .prepare(
          `SELECT a.start_at, s.name || ' (' || (SELECT name FROM masters WHERE id = a.master_id) || ')' AS service_name,
                  u.first_name, u.last_name, u.username, u.phone
           FROM appointments a
           JOIN users u ON u.id = a.user_id
           JOIN services s ON s.id = a.service_id
           WHERE (? = 0 OR a.master_id = ?)
             AND a.status IN ('pending', 'confirmed')
             AND a.start_at >= ? AND a.start_at < ?
           ORDER BY a.start_at
           LIMIT 100`
        )
        .bind(scope, scope, from, to)
        .all<{
          start_at: number; service_name: string; first_name: string | null;
          last_name: string | null; username: string | null; phone: string | null;
        }>();

      const title =
        kind === "today"
          ? `\u0417\u0430\u043f\u0438\u0441\u0438 \u043d\u0430 \u0441\u0435\u0433\u043e\u0434\u043d\u044f (${formatDate(startDate)})`
          : kind === "tomorrow"
          ? `\u0417\u0430\u043f\u0438\u0441\u0438 \u043d\u0430 \u0437\u0430\u0432\u0442\u0440\u0430 (${formatDate(startDate)})`
          : `\u0417\u0430\u043f\u0438\u0441\u0438 \u043d\u0430 7 \u0434\u043d\u0435\u0439, \u043d\u0430\u0447\u0438\u043d\u0430\u044f \u0441 ${formatDate(startDate)}`;

      let text = title + ":\n";
      if (rows.results.length === 0) text += "\n\u0417\u0430\u043f\u0438\u0441\u0435\u0439 \u043d\u0435\u0442.";
      let lastDay = "";
      for (const r of rows.results) {
        const day = moscowDate(new Date(r.start_at * 1000));
        if (kind === "week" && day !== lastDay) {
          text += `\n${formatDate(day)}\n`;
          lastDay = day;
        }
        const name = [r.first_name, r.last_name].filter(Boolean).join(" ") || "\u0411\u0435\u0437 \u0438\u043c\u0435\u043d\u0438";
        const contact = [r.username ? "@" + r.username : "", r.phone ?? ""]
          .filter(Boolean)
          .join(", ");
        text += `\n${formatTime(r.start_at)} \u2014 ${r.service_name}\n${name}${contact ? " (" + contact + ")" : ""}\n`;
      }
      if (text.length > 3900) text = text.slice(0, 3900) + "\n\u2026";

      await ctx.answerCallbackQuery();
      try {
        await ctx.editMessageText(text, { reply_markup: adminKeyboard });
      } catch (error) {
        console.error("Admin panel edit error:", error);
      }
    });

    const loadMyAppointment = (apptId: number, tgId: number) =>
      db
        .prepare(
          `SELECT a.id, a.master_id, a.service_id, a.start_at, a.end_at,
                  s.name AS service_name, s.duration_minutes, (SELECT name FROM masters WHERE id = a.master_id) AS master_name
           FROM appointments a
           JOIN users u ON u.id = a.user_id
           JOIN services s ON s.id = a.service_id
           WHERE a.id = ? AND u.telegram_id = ?
             AND a.status IN ('pending', 'confirmed')
             AND a.start_at > unixepoch()`
        )
        .bind(apptId, tgId)
        .first<{
          id: number; master_id: number; service_id: number; start_at: number;
          end_at: number; service_name: string; duration_minutes: number; master_name: string | null;
        }>();

    telegramBot.callbackQuery(/^rs:(\d+)$/, async (ctx) => {
      const apptId = Number(ctx.match[1]);
      const appt = await loadMyAppointment(apptId, ctx.from?.id ?? 0);
      if (!appt) {
        await ctx.answerCallbackQuery({ text: "\u0417\u0430\u043f\u0438\u0441\u044c \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430 \u0438\u043b\u0438 \u0443\u0436\u0435 \u043d\u0435\u0430\u043a\u0442\u0443\u0430\u043b\u044c\u043d\u0430.", show_alert: true });
        return;
      }
      const sched = await db
        .prepare("SELECT weekday FROM work_schedules WHERE master_id = ?")
        .bind(appt.master_id)
        .all<{ weekday: number }>();
      const workDays = sched.results.map((r) => r.weekday);

      const keyboard = new InlineKeyboard();
      const today = new Date();
      for (let offset = 0; offset < 14; offset++) {
        const date = new Date(today);
        date.setUTCDate(date.getUTCDate() + offset);
        const dateString = moscowDate(date);
        if (workDays.includes(weekday(dateString)) && dateString >= moscowDate(new Date())) {
          keyboard.text(formatDate(dateString), `rsd:${apptId}:${dateString}`).row();
        }
      }
      await ctx.answerCallbackQuery();
      await ctx.reply(
        `\u041f\u0435\u0440\u0435\u043d\u043e\u0441 \u0437\u0430\u043f\u0438\u0441\u0438: ${appt.service_name}\n\u0421\u0435\u0439\u0447\u0430\u0441: ${formatDate(moscowDate(new Date(appt.start_at * 1000)))}, ${formatTime(appt.start_at)} \u041c\u0421\u041a\n\n\u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u043d\u043e\u0432\u0443\u044e \u0434\u0430\u0442\u0443:`,
        { reply_markup: keyboard }
      );
    });

    telegramBot.callbackQuery(/^rsd:(\d+):(\d{4}-\d{2}-\d{2})$/, async (ctx) => {
      const apptId = Number(ctx.match[1]);
      const dateString = ctx.match[2];
      const appt = await loadMyAppointment(apptId, ctx.from?.id ?? 0);
      if (!appt) {
        await ctx.answerCallbackQuery({ text: "\u0417\u0430\u043f\u0438\u0441\u044c \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430 \u0438\u043b\u0438 \u0443\u0436\u0435 \u043d\u0435\u0430\u043a\u0442\u0443\u0430\u043b\u044c\u043d\u0430.", show_alert: true });
        return;
      }
      const masterId = appt.master_id;

      const schedule = await db
        .prepare("SELECT start_time, end_time FROM work_schedules WHERE master_id = ? AND weekday = ?")
        .bind(masterId, weekday(dateString))
        .first<{ start_time: string; end_time: string }>();
      if (!schedule) {
        await ctx.answerCallbackQuery();
        await ctx.reply("\u0412 \u044d\u0442\u043e\u0442 \u0434\u0435\u043d\u044c \u043c\u0430\u0441\u0442\u0435\u0440 \u043d\u0435 \u0440\u0430\u0431\u043e\u0442\u0430\u0435\u0442.");
        return;
      }

      const exception = await db
        .prepare(
          "SELECT is_day_off, start_time, end_time FROM schedule_exceptions WHERE master_id = ? AND exception_date = ?"
        )
        .bind(masterId, dateString)
        .first<{ is_day_off: number; start_time: string | null; end_time: string | null }>();
      if (exception?.is_day_off === 1) {
        await ctx.answerCallbackQuery();
        await ctx.reply("\u041d\u0430 \u044d\u0442\u0443 \u0434\u0430\u0442\u0443 \u043c\u0430\u0441\u0442\u0435\u0440 \u043d\u0435 \u0440\u0430\u0431\u043e\u0442\u0430\u0435\u0442.");
        return;
      }

      const workStart = toTimestamp(dateString, exception?.start_time || schedule.start_time);
      const workEnd = toTimestamp(dateString, exception?.end_time || schedule.end_time);
      const durationSeconds = appt.duration_minutes * 60;
      const now = Math.floor(Date.now() / 1000);

      const others = await db
        .prepare(
          `SELECT start_at, end_at
           FROM appointments
           WHERE master_id = ?
             AND status IN ('pending', 'confirmed')
             AND id != ?
             AND start_at < ?
             AND end_at > ?`
        )
        .bind(masterId, apptId, workEnd, workStart)
        .all<{ start_at: number; end_at: number }>();

      const keyboard = new InlineKeyboard();
      let availableCount = 0;
      for (
        let slotStart = workStart;
        slotStart + durationSeconds <= workEnd;
        slotStart += 10 * 60
      ) {
        if (slotStart <= now) continue;
        const slotEnd = slotStart + durationSeconds;
        const occupied = others.results.some(
          (o) => slotStart < o.end_at && slotEnd > o.start_at
        );
        if (!occupied) {
          keyboard.text(formatTime(slotStart), `rst:${apptId}:${slotStart}`);
          availableCount++;
          if (availableCount % 3 === 0) keyboard.row();
        }
      }

      await ctx.answerCallbackQuery();
      if (availableCount === 0) {
        await ctx.reply(`\u041d\u0430 ${formatDate(dateString)} \u0441\u0432\u043e\u0431\u043e\u0434\u043d\u043e\u0433\u043e \u0432\u0440\u0435\u043c\u0435\u043d\u0438 \u043d\u0435\u0442. \u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0434\u0440\u0443\u0433\u0443\u044e \u0434\u0430\u0442\u0443.`);
        return;
      }
      await ctx.reply(
        `\u041d\u043e\u0432\u0430\u044f \u0434\u0430\u0442\u0430: ${formatDate(dateString)}\n\u0423\u0441\u043b\u0443\u0433\u0430: ${appt.service_name}\n\n\u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0432\u0440\u0435\u043c\u044f (\u041c\u0421\u041a):`,
        { reply_markup: keyboard }
      );
    });

    telegramBot.callbackQuery(/^rst:(\d+):(\d+)$/, async (ctx) => {
      const apptId = Number(ctx.match[1]);
      const newStart = Number(ctx.match[2]);
      const tgId = ctx.from?.id ?? 0;
      const now = Math.floor(Date.now() / 1000);
      const appt = await loadMyAppointment(apptId, tgId);
      if (!appt || newStart <= now) {
        await ctx.answerCallbackQuery({ text: "\u0417\u0430\u043f\u0438\u0441\u044c \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430 \u0438\u043b\u0438 \u0432\u0440\u0435\u043c\u044f \u0443\u0436\u0435 \u043f\u0440\u043e\u0448\u043b\u043e.", show_alert: true });
        return;
      }
      const newEnd = newStart + appt.duration_minutes * 60;

      try {
        const res = await db
          .prepare(
            `UPDATE appointments SET start_at = ?, end_at = ?, updated_at = unixepoch()
             WHERE id = ?
               AND status IN ('pending', 'confirmed')
               AND user_id = (SELECT id FROM users WHERE telegram_id = ?)`
          )
          .bind(newStart, newEnd, apptId, tgId)
          .run();
        if (res.meta.changes !== 1) throw new Error("appointment not updated");
      } catch (error) {
        console.error("Reschedule error:", error);
        await ctx.answerCallbackQuery({
          text: "\u041a \u0441\u043e\u0436\u0430\u043b\u0435\u043d\u0438\u044e, \u044d\u0442\u043e \u0432\u0440\u0435\u043c\u044f \u0443\u0436\u0435 \u0437\u0430\u043d\u044f\u0442\u043e. \u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0434\u0440\u0443\u0433\u043e\u0435.",
          show_alert: true,
        });
        return;
      }

      try {
        if (newStart - now > 900) {
          const remindAt = Math.max(newStart - 7200, now);
          const upd = await db
            .prepare("UPDATE reminder_jobs SET remind_at = ?, status = 'pending' WHERE appointment_id = ?")
            .bind(remindAt, apptId)
            .run();
          if (upd.meta.changes === 0) {
            await db
              .prepare(
                "INSERT OR IGNORE INTO reminder_jobs (appointment_id, remind_at, status) VALUES (?, ?, 'pending')"
              )
              .bind(apptId, remindAt)
              .run();
          }
        } else {
          await db
            .prepare("UPDATE reminder_jobs SET status = 'skipped' WHERE appointment_id = ?")
            .bind(apptId)
            .run();
        }
        await db
          .prepare(
            "INSERT INTO audit_log (action, entity_type, entity_id, details) VALUES ('client_rescheduled', 'appointment', ?, ?)"
          )
          .bind(apptId, String(tgId))
          .run();
      } catch (error) {
        console.error("Reschedule bookkeeping error:", error);
      }

      await ctx.answerCallbackQuery();
      await ctx.editMessageText(
        `\u0417\u0430\u043f\u0438\u0441\u044c \u043f\u0435\u0440\u0435\u043d\u0435\u0441\u0435\u043d\u0430!\n\n\u041c\u0430\u0441\u0442\u0435\u0440: ${appt.master_name ?? ""}\n\u0423\u0441\u043b\u0443\u0433\u0430: ${appt.service_name}\n\u0414\u0430\u0442\u0430: ${formatDate(moscowDate(new Date(newStart * 1000)))}\n\u0412\u0440\u0435\u043c\u044f: ${formatTime(newStart)} \u041c\u0421\u041a\n\n\u0416\u0434\u0451\u043c \u0432\u0430\u0441!`
      );

      try {
        await notifyAdmins(
          env,
          "\u{1f504} \u041a\u043b\u0438\u0435\u043d\u0442 \u043f\u0435\u0440\u0435\u043d\u0451\u0441 \u0437\u0430\u043f\u0438\u0441\u044c\n\n\u041c\u0430\u0441\u0442\u0435\u0440: " + (appt.master_name ?? "") + "\n\u0423\u0441\u043b\u0443\u0433\u0430: " + appt.service_name +
            "\n\u0411\u044b\u043b\u043e: " + formatDate(moscowDate(new Date(appt.start_at * 1000))) + ", " + formatTime(appt.start_at) +
            "\n\u0421\u0442\u0430\u043b\u043e: " + formatDate(moscowDate(new Date(newStart * 1000))) + ", " + formatTime(newStart) + " \u041c\u0421\u041a" +
            "\n\u041a\u043b\u0438\u0435\u043d\u0442: " + ([ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || "\u0411\u0435\u0437 \u0438\u043c\u0435\u043d\u0438") +
            (ctx.from?.username ? " (@" + ctx.from.username + ")" : ""),
            appt.master_id
        );
      } catch (error) {
        console.error("Admin notify (reschedule) error:", error);
      }
      try {
        await offerSlot(env, appt.master_id, appt.start_at, tgId);
      } catch (error) {
        console.error("Waitlist offer (reschedule) error:", error);
      }
    });

    telegramBot.on("message", async (ctx) => {
      if (ctx.message.text) {
        await ctx.reply(
          "Чтобы записаться, используйте команду /start и выберите услугу."
        );
      }
    });

    const handleUpdate = webhookCallback(telegramBot, "cloudflare-mod");
    return handleUpdate(request);
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    const db = env.barbershop_db;
    const now = Math.floor(Date.now() / 1000);

    const due = await db
      .prepare(
        `SELECT r.id, a.id AS appointment_id, a.start_at, u.telegram_id, s.name AS service_name, (SELECT name FROM masters WHERE id = a.master_id) AS master_name
         FROM reminder_jobs r
         JOIN appointments a ON a.id = r.appointment_id
         JOIN users u ON u.id = a.user_id
         JOIN services s ON s.id = a.service_id
         WHERE r.status = 'pending'
           AND r.remind_at <= ?
           AND a.status IN ('pending', 'confirmed')
           AND a.start_at > ?
         ORDER BY r.remind_at
         LIMIT 50`
      )
      .bind(now, now)
      .all<{ id: number; appointment_id: number; start_at: number; telegram_id: number; service_name: string; master_name: string | null }>();

    for (const r of due.results) {
      const claim = await db
        .prepare("UPDATE reminder_jobs SET status = 'sending' WHERE id = ? AND status = 'pending'")
        .bind(r.id)
        .run();
      if (claim.meta.changes !== 1) continue;

      try {
        const text =
          "\u041d\u0430\u043f\u043e\u043c\u0438\u043d\u0430\u043d\u0438\u0435 \u043e \u0437\u0430\u043f\u0438\u0441\u0438!\n\n\u041c\u0430\u0441\u0442\u0435\u0440: " + r.master_name + "\n\u0423\u0441\u043b\u0443\u0433\u0430: " + r.service_name +
          "\n\u0414\u0430\u0442\u0430: " + formatDate(moscowDate(new Date(r.start_at * 1000))) +
          "\n\u0412\u0440\u0435\u043c\u044f: " + formatTime(r.start_at) +
          " \u041c\u0421\u041a\n\n\u0416\u0434\u0451\u043c \u0432\u0430\u0441!";
        const resp = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: r.telegram_id, text, reply_markup: { inline_keyboard: [[{ text: "✅ Приду", callback_data: "attend:" + r.appointment_id }], [{ text: "❌ Отменить запись", callback_data: "cancel:" + r.appointment_id }]] } }),
          }
        );
        const data = (await resp.json()) as { ok: boolean };
        if (!resp.ok || !data.ok) throw new Error("Telegram send failed");

        await db
          .prepare("UPDATE reminder_jobs SET status = 'sent', sent_at = unixepoch() WHERE id = ?")
          .bind(r.id)
          .run();
      } catch (error) {
        console.error("Reminder error:", r.id, error);
        await db
          .prepare("UPDATE reminder_jobs SET status = 'pending' WHERE id = ?")
          .bind(r.id)
          .run();
      }
    }
    const expired = await db
      .prepare(
        "SELECT id, master_id, start_at FROM waitlist_offers WHERE status = 'offered' AND expires_at <= ?"
      )
      .bind(now)
      .all<{ id: number; master_id: number; start_at: number }>();
    for (const o of expired.results) {
      await db
        .prepare("UPDATE waitlist_offers SET status = 'expired' WHERE id = ? AND status = 'offered'")
        .bind(o.id)
        .run();
      try {
        await offerSlot(env, o.master_id, o.start_at, 0);
      } catch (error) {
        console.error("Expired offer error:", error);
      }
    }
    const mskHour = Math.floor(((now + 3 * 3600) % 86400) / 3600);
    if (mskHour >= 10 && mskHour < 20) {
      const back = await db
        .prepare(
          `SELECT a.id, u.telegram_id
           FROM appointments a
           JOIN users u ON u.id = a.user_id
           WHERE a.status IN ('pending', 'confirmed')
             AND a.start_at <= ? AND a.start_at > ?
             AND NOT EXISTS (
               SELECT 1 FROM appointments n
               WHERE n.user_id = a.user_id
                 AND n.status IN ('pending', 'confirmed')
                 AND n.start_at > a.start_at
             )
             AND NOT EXISTS (
               SELECT 1 FROM audit_log l
               WHERE l.action = 'return_sent' AND l.entity_type = 'appointment' AND l.entity_id = a.id
             )
           ORDER BY a.start_at
           LIMIT 20`
        )
        .bind(now - 21 * 86400, now - 28 * 86400)
        .all<{ id: number; telegram_id: number }>();

      for (const b of back.results) {
        try {
          await db
            .prepare(
              "INSERT INTO audit_log (action, entity_type, entity_id, details) VALUES ('return_sent', 'appointment', ?, ?)"
            )
            .bind(b.id, String(b.telegram_id))
            .run();
          await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: b.telegram_id,
              text: "\u0417\u0434\u0440\u0430\u0432\u0441\u0442\u0432\u0443\u0439\u0442\u0435! \u0421 \u0432\u0430\u0448\u0435\u0433\u043e \u0432\u0438\u0437\u0438\u0442\u0430 \u043f\u0440\u043e\u0448\u043b\u043e \u0442\u0440\u0438 \u043d\u0435\u0434\u0435\u043b\u0438. \u0415\u0441\u043b\u0438 \u043f\u043e\u0440\u0430 \u043e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u0441\u0442\u0440\u0438\u0436\u043a\u0443, \u043d\u0430\u0436\u043c\u0438\u0442\u0435 \u043a\u043d\u043e\u043f\u043a\u0443 \u0438 \u0432\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0443\u0434\u043e\u0431\u043d\u043e\u0435 \u0432\u0440\u0435\u043c\u044f.",
              reply_markup: {
                inline_keyboard: [[{ text: "\u0417\u0430\u043f\u0438\u0441\u0430\u0442\u044c\u0441\u044f", callback_data: "show_services" }]],
              },
            }),
          });
        } catch (error) {
          console.error("Return message error:", b.id, error);
        }
      }
    }
  },
};
