/**
 * @file AI Cockpit model accounts registry: subscriptions are derived on every read and can never join a pool; api_key and local accounts persist in models.json (env var names only, never key values).
 * @author Caglar Ulkuderner
 */

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const storeFile = () =>
  path.join(process.env.AI_COCKPIT_HOME || path.join(os.homedir(), ".ai-cockpit"), "models.json");

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// Test hook: replaces the subscriptions source.
let subsSource = () => require("./subscriptions").list();
function _setSubscriptionsSource(fn) {
  subsSource = fn || (() => require("./subscriptions").list());
}

/** Whole models.json; a missing or corrupt file reads as {}. Other tasks own other top-level keys. */
function readStore() {
  try {
    const obj = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

function writeStore(obj) {
  const file = storeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const LIMIT_SOURCE = { claude: "claude-limits", codex: "codex-rollout" };

function subscriptionAccounts() {
  try {
    return (subsSource()?.items || []).map((s) => ({
      id: `sub:${s.provider}`,
      provider: s.provider,
      account: s.name || s.provider,
      type: "subscription",
      limit_source: LIMIT_SOURCE[s.provider] || "none",
      pool: false,
      scope: "this-machine-own-tool",
    }));
  } catch {
    return [];
  }
}

const storedAccounts = () => (Array.isArray(readStore().accounts) ? readStore().accounts : []);

function listAccounts() {
  return [...subscriptionAccounts(), ...storedAccounts()];
}

const SECRET_FIELDS = ["key", "token", "api_key", "apiKey", "secret", "password"];
const KEY_ENV = /^[A-Z][A-Z0-9_]{1,63}$/;

function addAccount(input) {
  const i = input && typeof input === "object" ? input : {};
  if (i.type === "subscription")
    throw fail("Abonelik hesapları elle eklenemez, otomatik algılanır");
  if (i.type !== "api_key" && i.type !== "local") throw fail("Geçersiz hesap türü");
  if (SECRET_FIELDS.some((f) => f in i))
    throw fail("Anahtar değeri kaydedilmez, yalnız ortam değişkeni adı verilir");
  if (
    typeof i.provider !== "string" ||
    !i.provider.trim() ||
    typeof i.account !== "string" ||
    !i.account.trim()
  )
    throw fail("Sağlayıcı ve hesap adı gerekli");
  const acc = {
    id: `acc:${crypto.randomUUID()}`,
    provider: i.provider.trim(),
    account: i.account.trim(),
    type: i.type,
    limit_source: "manual",
    pool: false,
    scope: null,
  };
  if (i.type === "api_key") {
    if (typeof i.key_env !== "string" || !KEY_ENV.test(i.key_env))
      throw fail("key_env büyük harf ve altçizgili bir ortam değişkeni adı olmalı");
    acc.key_env = i.key_env;
  }
  if (i.base_url != null && i.base_url !== "") {
    let ok = false;
    try {
      ok = /^https?:$/.test(new URL(i.base_url).protocol);
    } catch {}
    if (!ok) throw fail("base_url http veya https adresi olmalı");
    acc.base_url = i.base_url;
  }
  const store = readStore();
  writeStore({ ...store, accounts: [...storedAccounts(), acc] });
  return acc;
}

function setPool(id, pool) {
  const store = readStore();
  const accounts = storedAccounts();
  const acc = accounts.find((a) => a.id === id);
  if (!acc) {
    if (subscriptionAccounts().some((a) => a.id === id))
      throw fail("Abonelik hesapları havuza eklenemez");
    throw fail("Hesap bulunamadı", 404);
  }
  if (typeof pool !== "boolean") throw fail("pool true veya false olmalı");
  if (pool && acc.type !== "api_key") throw fail("Abonelik hesapları havuza eklenemez");
  acc.pool = pool;
  writeStore({ ...store, accounts });
  return acc;
}

function removeAccount(id) {
  const accounts = storedAccounts();
  if (!accounts.some((a) => a.id === id)) {
    if (subscriptionAccounts().some((a) => a.id === id)) throw fail("Abonelik hesapları silinemez");
    throw fail("Hesap bulunamadı", 404);
  }
  writeStore({ ...readStore(), accounts: accounts.filter((a) => a.id !== id) });
}

module.exports = {
  readStore,
  writeStore,
  listAccounts,
  addAccount,
  setPool,
  removeAccount,
  _setSubscriptionsSource,
};
