// Service worker: liga/desliga a regra que relaxa o CSP da pagina do anuncio
// (a regra do chat, que remove X-Frame-Options, ja vem ativa no manifest) e
// envia os lances para a API de negociacao da OLX.

const PAGE_CSP_RULESET = 'page_csp';

const OFFER_URL = 'https://payment-by-chat-api.olx.com.br/negotiation/offer';
// Chave publica que o app de chat da OLX manda em toda chamada a essa API.
const OFFER_TEAM_KEY = 'hQIPDF7Bfpw2WJUDwr9GV21jIoDSEJGl';
const OFFER_ORIGIN_RULE_ID = 1;

async function isPageCspRelaxed() {
  const ids = await chrome.declarativeNetRequest.getEnabledRulesets();
  return ids.includes(PAGE_CSP_RULESET);
}

async function setPageCspRelaxed(enabled) {
  await chrome.declarativeNetRequest.updateEnabledRulesets(
    enabled
      ? { enableRulesetIds: [PAGE_CSP_RULESET] }
      : { disableRulesetIds: [PAGE_CSP_RULESET] }
  );
  return isPageCspRelaxed();
}

// O fetch sai do service worker (escapa do CORS e leva os cookies da OLX, ja que
// temos host_permissions), mas com Origin chrome-extension://. Esta regra faz a
// chamada parecer vir do app de chat, como a original. tabIds [-1] = so
// requisicoes fora de abas, ou seja, as da propria extensao.
const offerHeadersReady = chrome.declarativeNetRequest
  .updateSessionRules({
    removeRuleIds: [OFFER_ORIGIN_RULE_ID],
    addRules: [
      {
        id: OFFER_ORIGIN_RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'origin', operation: 'set', value: 'https://chat.olx.com.br' },
            { header: 'referer', operation: 'set', value: 'https://chat.olx.com.br/' },
          ],
        },
        condition: {
          requestDomains: ['payment-by-chat-api.olx.com.br'],
          tabIds: [chrome.tabs.TAB_ID_NONE],
        },
      },
    ],
  })
  .catch((e) => console.warn('olx-inline-chat: regra de origem do lance falhou', e));

// offeredPrice vai em centavos (mesmo formato do app de chat).
async function sendOffer(listId, priceCents) {
  await offerHeadersReady;
  const res = await fetch(OFFER_URL, {
    method: 'POST',
    credentials: 'include',
    headers: {
      accept: '*/*',
      'content-type': 'application/json',
      'user-platform': 'web',
      'x-olx-team-key': OFFER_TEAM_KEY,
    },
    body: JSON.stringify({ ad: { listId: String(listId) }, offeredPrice: priceCents }),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch (_) {
    body = text.slice(0, 300);
  }
  return { ok: res.ok, status: res.status, body };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'get-page-csp-relaxed') {
    isPageCspRelaxed().then((v) => sendResponse({ relaxed: v }));
    return true; // resposta assincrona
  }

  if (msg.type === 'set-page-csp-relaxed') {
    setPageCspRelaxed(!!msg.value)
      .then((v) => sendResponse({ relaxed: v }))
      .catch((e) => sendResponse({ error: String(e) }));
    return true;
  }

  if (msg.type === 'send-offer') {
    const cents = Math.round(Number(msg.priceCents));
    if (!/^\d+$/.test(String(msg.listId || '')) || !(cents > 0)) {
      sendResponse({ ok: false, status: 0, body: 'lance invalido' });
      return;
    }
    sendOffer(msg.listId, cents)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, status: 0, body: String(e) }));
    return true;
  }
});
