export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type SendMail = (mail: Mail) => Promise<void>;

/** The mail with a code, for a new account and for a forgotten password alike. */
export function codeMail(to: string, code: string): Mail {
  const lead = "Enter this code in Presio to confirm your email address and set your password:";
  const rest = "It works for 15 minutes. If you didn't ask for it, you can ignore this email.";
  return {
    to,
    subject: `${code} is your Presio code`,
    text: `${lead}\n\n${code}\n\n${rest}\n`,
    html:
      `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#111;max-width:420px">` +
      `<p>${lead}</p><p style="font:600 28px ui-monospace,monospace;letter-spacing:6px">${code}</p>` +
      `<p style="color:#666">${rest}</p></div>`,
  };
}
