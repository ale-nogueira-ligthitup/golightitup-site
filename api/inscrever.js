/**
 * POST /api/inscrever
 *
 * Recebe o formulário das iscas "Peptídeos sem mistério" (peptideos.html) e
 * "Fototerapia sem mistério" (fototerapia.html), valida e cria o contato na
 * Brevo com CONFIRMAÇÃO DUPLA (todos os países). O contato só entra na lista
 * (id 6) depois de clicar no link do e-mail de confirmação.
 *
 * Campo oculto `isca`: "peptideos" (padrão) ou "fototerapia". Qualquer outro
 * valor, ou campo ausente, é tratado como peptideos.
 *
 * Variáveis de ambiente (Vercel → Settings → Environment Variables):
 *   BREVO_API_KEY          chave de API da Brevo (obrigatória, nunca no código)
 *   BREVO_DOI_TEMPLATE_ID  id numérico do template de confirmação dupla (obrigatória)
 *   BREVO_DOI_REDIRECT     URL após o clique de confirmação
 *                          (padrão https://golightitup.com/peptideos-obrigada.html)
 *   BREVO_LIST_ID          opcional, padrão 6 (Isca Peptídeos), vale para as duas iscas
 *   BREVO_DOI_TEMPLATE_ID_FOTO  opcional, padrão 27 (confirmação dupla da isca Fototerapia)
 *
 * Privacidade: nenhum log com e-mail, nome ou chave. Só códigos de status.
 */

const BREVO_DOI_URL = "https://api.brevo.com/v3/contacts/doubleOptinConfirmation";
const DEFAULT_REDIRECT = "https://golightitup.com/peptideos-obrigada.html";
const DEFAULT_LIST_ID = 6;
const FOTO_REDIRECT = "https://golightitup.com/fototerapia-obrigada.html";
const FOTO_TEMPLATE_PADRAO = "27";

const PAISES = new Set(["US", "CA", "MX", "PT", "EU", "JP", "AU", "NZ", "ASIA", "BR", "OUTRO"]);
const INTERESSES = new Set(["cuidar_fase", "envelhecer_qv", "ciencia", "construir_algo"]);
const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[a-z]{2,}$/i;

const ALLOWED_HOSTS = [/^golightitup\.com$/, /^www\.golightitup\.com$/, /\.vercel\.app$/, /^localhost(:\d+)?$/, /^127\.0\.0\.1(:\d+)?$/];

// Configuração de cada isca. Lida a cada chamada (variáveis de ambiente em tempo de execução).
function resolverIsca(value) {
  return clean(value, 20).toLowerCase() === "fototerapia" ? "fototerapia" : "peptideos";
}

function configIsca(isca, env) {
  const listId = parseInt(env.BREVO_LIST_ID || "", 10) || DEFAULT_LIST_ID;
  if (isca === "fototerapia") {
    return {
      isca,
      pagina: "/fototerapia.html",
      origem: "Isca Fototerapia",
      formulario: "golightitup.com/fototerapia",
      templateId: parseInt(env.BREVO_DOI_TEMPLATE_ID_FOTO || FOTO_TEMPLATE_PADRAO, 10),
      redirectionUrl: FOTO_REDIRECT,
      listId,
    };
  }
  return {
    isca: "peptideos",
    pagina: "/peptideos.html",
    origem: "Isca Peptídeos",
    formulario: "golightitup.com/peptideos",
    templateId: parseInt(env.BREVO_DOI_TEMPLATE_ID || "", 10),
    redirectionUrl: env.BREVO_DOI_REDIRECT || DEFAULT_REDIRECT,
    listId,
  };
}

function montarPayload(campos, cfg, now) {
  const attributes = {
    PAIS: campos.pais,
    INTERESSE: campos.interesse,
    ORIGEM: cfg.origem,
    TRILHO: trilhoPara(campos.pais, campos.interesse),
    CONSENTIMENTO: `Formulário ${cfg.formulario}, caixa marcada pela pessoa, confirmação dupla enviada · ${now.toISOString()}`,
    DATA_CADASTRO: dataHojeNY(now),
  };
  if (campos.nome) attributes.FIRSTNAME = campos.nome;
  if (campos.paisOutro) attributes.PAIS_OUTRO = campos.paisOutro;
  return {
    email: campos.email,
    attributes,
    includeListIds: [cfg.listId],
    templateId: cfg.templateId,
    redirectionUrl: cfg.redirectionUrl,
  };
}

function clean(value, max) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001F\u007F<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function isChecked(value) {
  return value === true || value === "true" || value === "on" || value === "sim" || value === "1";
}

function trilhoPara(pais, interesse) {
  if (pais === "BR") return "BRASIL"; // PAIS = Brasil manda sobre INTERESSE
  if (interesse === "construir_algo") return "OPORTUNIDADE";
  return "CLIENTE";
}

function dataHojeNY(now) {
  // AAAA-MM-DD no fuso da Ale (Orlando, America/New_York)
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function readBody(req) {
  const body = req.body;
  if (body && typeof body === "object") return body;
  if (typeof body === "string" && body.length) {
    const type = String(req.headers["content-type"] || "");
    try {
      if (type.includes("application/json")) return JSON.parse(body);
      return Object.fromEntries(new URLSearchParams(body));
    } catch (_) {
      return {};
    }
  }
  return {};
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // envio sem JavaScript (form nativo) ou ferramenta de teste
  try {
    const host = new URL(origin).host;
    return ALLOWED_HOSTS.some((re) => re.test(host));
  } catch (_) {
    return false;
  }
}

function wantsJson(req) {
  const accept = String(req.headers.accept || "");
  const type = String(req.headers["content-type"] || "");
  return accept.includes("application/json") || type.includes("application/json");
}

function reply(req, res, status, payload, pagina = "/peptideos.html") {
  if (wantsJson(req)) {
    res.status(status).json(payload);
    return;
  }
  // Envio sem JavaScript: volta para a página com a mensagem certa (âncora :target)
  const anchor = payload.ok ? "enviado" : "erro";
  res.setHeader("Location", `${pagina}#${anchor}`);
  res.status(303).end();
}

async function chamarBrevo(apiKey, payload) {
  const resp = await fetch(BREVO_DOI_URL, {
    method: "POST",
    headers: {
      "api-key": apiKey,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let data = null;
  try {
    data = await resp.json();
  } catch (_) {
    data = null;
  }
  return { status: resp.status, ok: resp.ok, code: data && data.code, message: data && data.message };
}

async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ ok: false, erro: "metodo" });
    return;
  }

  if (!originAllowed(req)) {
    res.status(403).json({ ok: false, erro: "origem" });
    return;
  }

  const body = readBody(req);
  const cfg = configIsca(resolverIsca(body.isca), process.env);
  const pagina = cfg.pagina;

  // Honeypot: campo invisível para pessoas. Robô preenche, recebe "sucesso" e nada é gravado.
  if (clean(body.empresa, 200)) {
    reply(req, res, 200, { ok: true }, pagina);
    return;
  }

  const email = clean(body.email, 254).toLowerCase();
  const nome = clean(body.nome, 60);
  const pais = clean(body.pais, 10).toUpperCase();
  const paisOutro = pais === "OUTRO" ? clean(body.pais_outro, 60) : "";
  const interesse = clean(body.interesse, 30);
  const consentiu = isChecked(body.consentimento);

  if (!EMAIL_RE.test(email)) return reply(req, res, 400, { ok: false, erro: "email" }, pagina);
  if (!PAISES.has(pais)) return reply(req, res, 400, { ok: false, erro: "pais" }, pagina);
  if (!INTERESSES.has(interesse)) return reply(req, res, 400, { ok: false, erro: "interesse" }, pagina);
  if (!consentiu) return reply(req, res, 400, { ok: false, erro: "consentimento" }, pagina);

  const apiKey = process.env.BREVO_API_KEY;

  if (!apiKey || !Number.isInteger(cfg.templateId)) {
    console.error(`[inscrever] configuração ausente (BREVO_API_KEY ou template da isca ${cfg.isca})`);
    return reply(req, res, 500, { ok: false, erro: "servidor" }, pagina);
  }

  const payload = montarPayload({ email, nome, pais, paisOutro, interesse }, cfg, new Date());
  const attributes = payload.attributes;

  try {
    let result = await chamarBrevo(apiKey, payload);

    // PAIS_OUTRO é opcional: se o atributo ainda não existir na Brevo, tenta de novo sem ele.
    if (!result.ok && result.status === 400 && attributes.PAIS_OUTRO) {
      delete attributes.PAIS_OUTRO;
      result = await chamarBrevo(apiKey, payload);
    }

    if (result.ok) return reply(req, res, 200, { ok: true }, pagina);

    console.error(`[inscrever] Brevo respondeu ${result.status} ${result.code || ""}`.trim());
    if (result.status === 400 && /email/i.test(String(result.message || ""))) {
      return reply(req, res, 400, { ok: false, erro: "email" }, pagina);
    }
    return reply(req, res, 502, { ok: false, erro: "servidor" }, pagina);
  } catch (err) {
    console.error(`[inscrever] falha de rede ao chamar a Brevo: ${err && err.name}`);
    return reply(req, res, 502, { ok: false, erro: "servidor" }, pagina);
  }
}

module.exports = handler;
module.exports.trilhoPara = trilhoPara;
module.exports.dataHojeNY = dataHojeNY;
module.exports.resolverIsca = resolverIsca;
module.exports.configIsca = configIsca;
module.exports.montarPayload = montarPayload;
