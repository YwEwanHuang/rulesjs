// Clash Verge extension script
// Creates dedicated proxy groups and prepends service-specific rules.

const AI_GROUP = "🤖 OpenAI · Codex";
const CLAUDE_GROUP = "☁️ Anthropic Stable";
const ONEDRIVE_GROUP = "☁️ OneDrive Fallback";
const MANUAL_GROUP = "🔰 手动选择";
const BUILTIN_POLICIES = ["DIRECT", "REJECT", "REJECT-DROP", "COMPATIBLE", "PASS", "PASS-RULE"];
const PREFERRED_NODE = /gemini|日本|新加坡|狮城|獅城|美国|加拿大|🇯🇵|🇸🇬|japan|singapore|tokyo|osaka|(?:^|[^a-z])(?:jp|jpn|sg|sgp)(?![a-z])/i;
const CANADA_NODE = /加拿大|🇨🇦|canada/i;
const AI_NODE = new RegExp(`${PREFERRED_NODE.source}|${CANADA_NODE.source}`, "i");

// Measured on 2026-12-21. Prefer completed keep-alive runs, then successful requests and latency.
const AI_ORDER = [
  "日本 C12 低延迟优化",
  "日本 C03 联通优化路由",
  "日本 C18 低延迟优化",
  "日本 C14 移动优化路由",
  "加拿大 C01",
  "日本 C17 高带宽优化",
  "日本 C04 IPV6双栈本地路由",
  "加拿大 C07",
  "新加坡 A04 移动优化",
  "加拿大 C09",
  "加拿大 C06",
  "日本 C11 高带宽优化",
  "加拿大 C05",
  "日本 C15 联通优化路由",
  "加拿大 C10",
  "加拿大",
  "加拿大 C02",
  "日本 C10 IPV6双栈本地路由",
  "日本 C02 移动优化路由",
  "日本 C08 移动优化路由",
  "日本 C09 联通优化路由",
  "新加坡 A06 移动优化",
  "日本 C05 高带宽优化",
  "加拿大 C08",
  "加拿大 C03",
  "加拿大 C04",
  "日本 C19 电信优化路由",
  "IPv6 日本 C01 移动宽带优化",
  "日本 C07 电信优化路由",
  "日本 C01 电信优化路由",
  "日本 C16 IPV6双栈本地路由",
  "新加坡 A05 移动优化",
  "日本 C06 低延迟优化",
  "日本 C13 电信优化路由",
  "新加坡 A03 电信优化",
  "新加坡 A09 联通优化",
  "新加坡 A02 电信优化",
  "新加坡 A11 高带宽优化",
  "新加坡 A08 联通优化",
  "新加坡 A01 电信优化",
  "新加坡 A13 高带宽优化",
  "新加坡 A07 联通优化",
  "新加坡 A12 高带宽优化",
  "新加坡 A10 高带宽优化",
  "日本 IPv6"
];
function aiPriority(name) {
  const rank = AI_ORDER.indexOf(name);
  if (rank >= 0) return rank;
  return AI_ORDER.length + (/^美国\s+C01(?:\s|$)/i.test(name) ? 1 : 0);
}

function main(config) {
  config = config || {};

  const originalRules = Array.isArray(config["rules"]) ? config["rules"] : [];
  const proxies = (Array.isArray(config["proxies"]) ? config["proxies"] : []).filter(proxy =>
    proxy && typeof proxy.name === "string" && proxy.name.trim()
  );
  const proxyNames = new Set(proxies.map(proxy => proxy.name));
  const providers = Object.entries(config["proxy-providers"] || {})
    .filter(([, provider]) => provider && ["http", "file", "inline"].includes(provider.type))
    .map(([name]) => name);
  const nodes = [...new Set(proxies.filter(proxy => !BUILTIN_POLICIES.includes(proxy.name) &&
    !/^(?:direct|dns|pass(?:-rule)?|compatible|reject(?:-drop)?|rematch)$/i.test(proxy.type))
    .map(proxy => proxy.name))];
  const preferred = nodes.filter(name => PREFERRED_NODE.test(name));
  const fallbackNodes = [...preferred, ...nodes.filter(name => !PREFERRED_NODE.test(name))];

  ensureProxyGroup(config, ONEDRIVE_GROUP, fallbackNodes, providers, "DIRECT", {
    url: "https://api.onedrive.com/v1.0/drive",
    "expected-status": "401"
  });
  const aiNodes = nodes.filter(name => AI_NODE.test(name)).sort((a, b) => aiPriority(a) - aiPriority(b));
  ensureProxyGroup(config, AI_GROUP, aiNodes, providers, "REJECT", {
    // Probe the web origin directly. An API 401 can coexist with a broken web route.
    url: "https://chatgpt.com/",
    "expected-status": "200",
    interval: 120,
    "max-failed-times": 2
  });
  ensureProxyGroup(config, CLAUDE_GROUP, preferred.length ? preferred : nodes, providers, "REJECT");

  const priorityGroups = [MANUAL_GROUP, AI_GROUP, CLAUDE_GROUP];
  const groups = config["proxy-groups"];
  for (const name of priorityGroups.slice().reverse()) {
    const index = groups.findIndex(group => group && group.name === name);
    if (index >= 0) {
      groups.unshift(groups.splice(index, 1)[0]);
    }
  }
  const outboundNames = new Set([...BUILTIN_POLICIES, ...proxyNames]);
  const policies = new Set([...outboundNames, ...groups.map(group => group && group.name)]);
  for (const group of groups) {
    if (!group) continue;
    if (Array.isArray(group.proxies)) {
      group.proxies = group.proxies.filter(name => policies.has(name) && name !== group.name);
    }
    if (Array.isArray(group.use)) {
      group.use = group.use.filter(name => providers.includes(name));
    }
    if (group["empty-fallback"] && !outboundNames.has(group["empty-fallback"])) {
      group["empty-fallback"] = "REJECT";
    }
    if (!group.proxies?.length && !group.use?.length && !group["include-all"] &&
        !group["include-all-proxies"] && !(group["include-all-providers"] && providers.length)) {
      group.proxies = ["REJECT"];
    }
  }

  // An implicit GLOBAL is available to rules, but is created after user groups.
  policies.add("GLOBAL");

  const newRules = new Set();
  function addAiRules(clauses, group) {
    clauses.forEach(clause => newRules.add(`${clause},${group}`));
    // Mihomo skips a matching rule if its selected outbound cannot carry UDP.
    newRules.add(`AND,((NETWORK,UDP),(${anyOf(clauses)})),REJECT`);
  }

  addAiRules([
    "anthropic.com", "claude.ai", "claude.com", "claudeusercontent.com"
  ].map(domain => `DOMAIN-SUFFIX,${domain}`), CLAUDE_GROUP);

  // Microsoft Learn: required URLs and ports for OneDrive consumer.
  [
    "onedrive.com", "microsoftpersonalcontent.com", "onedrive.live.com", "1drv.ms", "files.1drv.com", "storage.live.com",
    "livefilestore.com", "docs.live.net", "storage.msn.com", "skydrive.live.com"
  ].forEach(domain => newRules.add(`DOMAIN-SUFFIX,${domain},${ONEDRIVE_GROUP}`));
  [
    "api.live.net", "apis.live.net", "skyapi.live.net", "snapi.live.net",
    "oneclient.sfx.ms", "skydrive.wns.windows.com", "odc.officeapps.live.com"
  ].forEach(domain => newRules.add(`DOMAIN,${domain},${ONEDRIVE_GROUP}`));

  // Limit shared sign-in and SharePoint routing to OneDrive.
  const oneDriveProcess = "PROCESS-NAME-REGEX,(?i)^onedrive(\\.exe)?$";
  const sharedOneDrive = anyOf([
    ...["login.microsoftonline.com", "login.live.com", "oauth.live.com", "g.live.com", "p.sfx.ms", "spoprod-a.akamaihd.net"]
      .map(domain => `DOMAIN,${domain}`),
    "DOMAIN-SUFFIX,sharepoint.com", "DOMAIN-SUFFIX,policies.live.net", "DOMAIN-SUFFIX,settings.live.net"
  ]);
  newRules.add(`AND,((${oneDriveProcess}),(${sharedOneDrive})),${ONEDRIVE_GROUP}`);

  if (groups.some(group => group && group.name === MANUAL_GROUP)) {
    [
      "ieee.org", "academia.edu", "researchgate.net", "sciencedirect.com", "springer.com", "acm.org",
      "nature.com"
    ].forEach(domain => newRules.add(`DOMAIN-SUFFIX,${domain},${MANUAL_GROUP}`));
  }

  addAiRules([
    // OpenAI / Codex WebSockets (ws.chatgpt.com and chatgpt.com) are covered here.
    ...["chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com", "oaistatsig.com", "openai.azure.com",
      "ai.google.dev", "tiktok.com", "tiktokv.com", "tiktokcdn.com", "tiktokcdn-us.com",
      "byteoversea.com", "ibytedtok.com", "musical.ly", "muscdn.com"
    ].map(domain => `DOMAIN-SUFFIX,${domain}`),
    // Use exact hosts for the documented CDN, sign-in and Gemini endpoints.
    // Keep the shared challenge host on the same exit without routing all of Cloudflare.
    ...["challenges.cloudflare.com", "cdn.openaimerge.com", "cdn.workos.com", "forwarder.workos.com", "frontend-apps-multi-region.workos.com",
      "images.workoscdn.com", "setup.workos.com", "workos.imgix.net",
      "gemini.google.com", "aistudio.google.com", "generativelanguage.googleapis.com"
    ].map(domain => `DOMAIN,${domain}`)
  ], AI_GROUP);
  // shortcut: IP-only Voice UDP/3478 needs a maintained IP list; do not match other apps on the same port.

  const local = anyOf([
    "DOMAIN-REGEX,^[^.]+$|(?:^|\\.)(?:localhost|local|lan|internal|home\\.arpa)$",
    // Only resolve for the process fallback, so private FQDNs remain with the subscription.
    "GEOIP,LAN", "IP-CIDR,100.64.0.0/10,no-resolve"
  ]);
  const claudeProcess = `AND,((PROCESS-NAME-REGEX,(?i)^claude(?: helper(?: \\(renderer\\))?)?(\\.exe)?$),(NOT,((${local}))))`;
  const processRules = [
    `${claudeProcess},${CLAUDE_GROUP}`,
    `AND,((NETWORK,UDP),(${claudeProcess})),REJECT`
  ];

  const finalRules = [];
  for (const rule of originalRules) {
    if (typeof rule !== "string" || processRules.includes(rule)) continue;
    const normalized = normalizeRule(rule, policies);
    if (/^\s*MATCH\s*,/i.test(normalized)) {
      finalRules.push(normalized);
    } else {
      newRules.add(normalized);
    }
  }
  // Explicit subscription rules (including LAN) take precedence over the process fallback.
  processRules.forEach(rule => newRules.add(rule));
  finalRules.forEach(rule => newRules.add(rule));
  config["rules"] = [...newRules];
  return config;
}

function anyOf(clauses) {
  return `OR,(${clauses.map(clause => `(${clause})`).join(",")})`;
}

function normalizeRule(rule, policies) {
  const parts = rule.split(",");
  const type = parts[0].trim().toUpperCase();
  // Match Mihomo's target positions; regexes and logical payloads can contain commas.
  const index = type === "MATCH" ? 1 :
    /^(?:AND|OR|NOT|DOMAIN-REGEX|PROCESS-(?:NAME|PATH)-REGEX)$/.test(type) ? parts.length - 1 : 2;
  if (type !== "SUB-RULE" && index > 0 && parts[index]?.trim() && !policies.has(parts[index].trim())) {
    parts[index] = "REJECT";
  }
  if (type === "GEOIP" && parts[1]?.trim().toUpperCase() === "CN" &&
      !parts.slice(3).some(param => param.trim() === "no-resolve")) {
    parts.push("no-resolve");
  }
  return parts.join(",");
}

function ensureProxyGroup(config, name, nodes, providers, emptyFallback, healthCheck) {
  const group = {
    name,
    type: healthCheck ? "fallback" : "select",
    "empty-fallback": emptyFallback
  };
  if (nodes.length || !providers.length) {
    group.proxies = nodes.length ? nodes : [emptyFallback];
  }
  if (providers.length) {
    group.use = providers;
    // Only the ChatGPT/Codex group excludes non-preferred provider nodes.
    group.filter = name === AI_GROUP ? `(?i)${AI_NODE.source}` : `(?i)${PREFERRED_NODE.source}\`.*`;
    group["exclude-type"] = "Direct|Compatible|Pass|PassRule|Reject|RejectDrop|Rematch|Dns";
  }
  if (healthCheck) {
    Object.assign(group, { interval: 300, timeout: 5000, lazy: true }, healthCheck);
  }
  upsertProxyGroup(config, group);
}

function upsertProxyGroup(config, group) {
  if (!Array.isArray(config["proxy-groups"])) {
    config["proxy-groups"] = [];
  }

  const index = config["proxy-groups"].findIndex(item => item && item.name === group.name);
  if (index >= 0) {
    config["proxy-groups"][index] = group;
    return;
  }

  config["proxy-groups"].unshift(group);
}