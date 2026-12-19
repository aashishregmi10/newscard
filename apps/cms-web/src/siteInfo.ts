/**
 * Who runs SAAR, and how to reach them — every public page (Contact, Privacy,
 * Terms, Delete account) reads it from here, so the real details are one edit.
 *
 * Supplied by the owners on 19 Dec 2026. Google Play's News and privacy rules
 * need a real contact, and the takedown promise on the About page is only as
 * good as the address it points to.
 */
export const SITE = {
  /** The registered business that publishes SAAR, as on the Play listing. */
  operator: 'Saar News Portal',
  address: 'Kathmandu, Nepal',
  emails: {
    publishers: 'saarnewsportal@gmail.com',
    advertising: 'saarnewsportal@gmail.com',
    legal: 'saarnewsportal@gmail.com',
    privacy: 'saarnewsportal@gmail.com',
  },
  /** When the Privacy Policy and Terms last changed. */
  policyDate: '19 December 2026',
} as const;
