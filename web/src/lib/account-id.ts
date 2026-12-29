// The short id an account is known by on the site: shown to its owner in the menu and to admins in place
// of an email. The start of the Firebase uid, so the full account can still be found from it.
export const accountId = (uid: string) => uid.slice(0, 8);
