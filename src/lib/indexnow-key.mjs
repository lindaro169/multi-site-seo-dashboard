// IndexNow 密钥：每个站一把，并在网站根目录放 https://<域名>/<密钥>.txt（内容为密钥本身）。
import crypto from 'node:crypto';

const KEY_RE = /^[A-Za-z0-9-]{8,128}$/;

export const isValidKey = (key) => KEY_RE.test(String(key || ''));

/** 32 位十六进制随机密钥（满足 IndexNow 的 8–128 位字母数字） */
export function generateKey(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

export const keyFileName = (key) => `${key}.txt`;
export const keyFileUrl = (domain, key) => `https://${domain}/${keyFileName(key)}`;

/** 给 sites 数组里的指定站写入新密钥；已有密钥则不覆盖。返回 { site, key, created } */
export function assignKey(sites, siteId, makeKey = generateKey) {
  const site = sites.find((s) => s.id === siteId || s.domain === siteId);
  if (!site) throw new Error(`Site "${siteId}" not found in sites.json`);
  if (site.indexNowKey) {
    if (!isValidKey(site.indexNowKey)) throw new Error(`Existing indexNowKey for ${site.domain} is not 8-128 letters/digits; fix it by hand, it was not overwritten.`);
    return { site, key: site.indexNowKey, created: false };
  }
  site.indexNowKey = makeKey();
  return { site, key: site.indexNowKey, created: true };
}

/** 检查密钥文件是否已能从站点根目录访问。返回 { ok, reason } */
export async function checkKeyFile(domain, key, fetchImpl = fetch) {
  const url = keyFileUrl(domain, key);
  try {
    const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, url, reason: `HTTP ${res.status}` };
    const body = (await res.text()).trim();
    if (body !== key) return { ok: false, url, reason: 'file content does not equal the key' };
    return { ok: true, url };
  } catch (err) {
    return { ok: false, url, reason: String(err?.message || err) };
  }
}
