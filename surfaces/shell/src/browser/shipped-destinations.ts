/**
 * Which Settings destinations, and links to them, this build contains (ADR 0097 §15, design §2.5).
 *
 * **Authorization is not availability.** The Settings response says what the viewer may use; a
 * destination appears only when it is authorized **and** listed here as shipped. An authorized but
 * unshipped destination is absent, every link to it is absent, and its typed URL is the ordinary
 * not-found page, never "You don't have permission". The shell keeps this table itself and never
 * infers availability from the server's response.
 *
 * | Destination or link | Ships in |
 * | --- | --- |
 * | Your access, and its account-home card | 19b |
 * | Roles & Access: overview, Find an Account, an Account's access, Roles, a role, a new role | 19b |
 * | Accounts: the directory, an Account's details, and "Or browse every Account" | 19c |
 * | Permission review, a review item, and every link to them | 19d |
 * | System's review card | 19d |
 *
 * Tests hold the table to the pages and routes the build actually has.
 */
export const SHIPPED = Object.freeze({
  yourAccess: true,
  rolesAndAccess: true,
  accountsDirectory: true,
  permissionReview: true,
  systemReviewCard: true,
} as const);
