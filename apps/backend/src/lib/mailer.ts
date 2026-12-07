import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../config/env";

/**
 * Outgoing mail, used only for password reset codes. Entirely optional: without SMTP_HOST the
 * backend has no mail and resets go through the admin instead (lib/passwordResets.ts). Any SMTP
 * account works — the free tiers of Brevo or Resend, or a Gmail app password.
 */
export function mailConfigured(): boolean {
  return !!env.smtp;
}

let transport: Transporter | null = null;

export async function sendMail(to: string, subject: string, text: string): Promise<void> {
  const smtp = env.smtp;
  if (!smtp) throw new Error("Mail isn't set up");
  transport ??= nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
  });
  await transport.sendMail({ from: smtp.from, to, subject, text });
}
