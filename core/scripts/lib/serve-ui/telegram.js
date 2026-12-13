// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-telegram: the Telegram card on the Setup page. Off by default; the bot token is sent once and never shown
// again (the service answers only whether one is set). A test message uses the form's values without saving them.

const EVENTS = ["received", "done", "failed", "waiting", "budget"];

export function telegramCard({ api, h, t, toast }) {
  const card = h("section", { class: "card", "aria-label": t("tg.title") });
  const draw = (cfg) => {
    const enabled = h("input", { type: "checkbox", checked: cfg.enabled, "data-action": "tg-enabled" });
    const token = h("input", { type: "password", autocomplete: "off", size: 40, placeholder: cfg.tokenSet ? t("tg.tokenKept") : "123456789:AA...", "data-action": "tg-token", "aria-label": t("tg.token") });
    const chat = h("input", { type: "text", size: 24, value: cfg.chatId, placeholder: "123456789", "data-action": "tg-chat", "aria-label": t("tg.chat") });
    const boxes = Object.fromEntries(EVENTS.map((e) => [e, h("input", { type: "checkbox", checked: cfg.events[e], "data-action": "tg-event" })]));
    const form = () => {
      const out = { enabled: enabled.checked, chatId: chat.value.trim(), events: Object.fromEntries(EVENTS.map((e) => [e, boxes[e].checked])) };
      if (token.value.trim()) out.token = token.value.trim();
      return out;
    };
    const save = async () => {
      try {
        draw(await api("/api/telegram", { method: "POST", body: form() }));
        toast(t("tg.saved"));
      } catch (e) {
        toast(e.message);
      }
    };
    const test = async () => {
      try {
        const r = await api("/api/telegram/test", { method: "POST", body: form() });
        toast(r.message);
      } catch (e) {
        toast(e.message);
      }
    };
    const clear = async () => {
      try {
        draw(await api("/api/telegram", { method: "POST", body: { token: "", enabled: false } }));
        toast(t("tg.cleared"));
      } catch (e) {
        toast(e.message);
      }
    };
    card.replaceChildren(
      h("strong", {}, t("tg.title")),
      h("p", { class: "muted" }, t("tg.blurb")),
      h("label", { class: "row" }, enabled, t("tg.enabled")),
      h("label", { class: "row" }, t("tg.token"), token, cfg.tokenSet ? h("button", { type: "button", "data-action": "tg-clear", onclick: clear }, t("tg.clear")) : null),
      h("label", { class: "row" }, t("tg.chat"), chat),
      h("div", { class: "row" }, ...EVENTS.map((e) => h("label", { class: "row" }, boxes[e], t(`tg.event.${e}`)))),
      h("div", { class: "row" },
        h("button", { type: "button", class: "primary", "data-action": "tg-save", onclick: save }, t("tg.save")),
        h("button", { type: "button", "data-action": "tg-test", onclick: test }, t("tg.test"))),
      cfg.lastError ? h("p", { class: "state failed" }, t("tg.lastError", { error: cfg.lastError })) : cfg.lastSentAt ? h("p", { class: "muted" }, t("tg.lastSent", { when: new Date(cfg.lastSentAt).toLocaleString() })) : null,
      cfg.dropped ? h("p", { class: "muted" }, t("tg.dropped", { n: cfg.dropped })) : null);
  };
  api("/api/telegram").then(draw).catch((e) => card.replaceChildren(h("p", { class: "muted" }, e.message)));
  return card;
}
