// Deployment pins the Worker to its configured zone or explicit HTTPS origins.
// Never trust a request Host header to choose an upstream that receives credentials.
declare const MAIL_ZONE: string

export interface SiteEnv {
  MAIL_ZONE?: string
  GATEWAY_ORIGIN?: string
  MAIL_ORIGIN?: string
  DAMAIL_CN_ORIGIN?: string
  DAMAIL_GLOBAL_ORIGIN?: string
}

export interface ServiceSites {
  gateway: string
  mail: string
  cn: string
  global: string
}

const ZONE_PATTERN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/

function normalizeZone(raw: string | undefined): string | null {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!value) return null
  if (!ZONE_PATTERN.test(value)) {
    throw new Error('Invalid MAIL_ZONE: expected a domain name such as example.org')
  }
  return value
}

function normalizeOrigin(raw: string | undefined, name: string): string | null {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return null
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`Invalid ${name}: expected an https origin`)
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`Invalid ${name}: expected an https origin without path, query, fragment, or credentials`)
  }
  return parsed.origin
}

export function serviceSites(zone: string): ServiceSites {
  return {
    gateway: 'https://mails.' + zone,
    mail: 'https://mail.' + zone,
    cn: 'https://damail.' + zone,
    global: 'https://dmails.' + zone,
  }
}

export const sites: ServiceSites = serviceSites(
  typeof MAIL_ZONE === 'undefined' ? 'example.org' : MAIL_ZONE,
)

export function resolveSites(env?: SiteEnv): ServiceSites {
  const zone = normalizeZone(env?.MAIL_ZONE)
  const base = zone ? serviceSites(zone) : sites
  return {
    gateway: normalizeOrigin(env?.GATEWAY_ORIGIN, 'GATEWAY_ORIGIN') ?? base.gateway,
    mail: normalizeOrigin(env?.MAIL_ORIGIN, 'MAIL_ORIGIN') ?? base.mail,
    cn: normalizeOrigin(env?.DAMAIL_CN_ORIGIN, 'DAMAIL_CN_ORIGIN') ?? base.cn,
    global: normalizeOrigin(env?.DAMAIL_GLOBAL_ORIGIN, 'DAMAIL_GLOBAL_ORIGIN') ?? base.global,
  }
}
