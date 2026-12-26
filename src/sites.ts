// Deployment pins the Worker to its configured zone. Never trust a request Host
// header to choose an upstream that receives credentials.
declare const MAIL_ZONE: string
export function serviceSites(zone: string) {
  return {
    gateway: 'https://mails.' + zone,
    mail: 'https://mail.' + zone,
    cn: 'https://damail.' + zone,
    global: 'https://dmails.' + zone,
  }
}
export const sites = serviceSites(typeof MAIL_ZONE === 'undefined' ? 'example.org' : MAIL_ZONE)
