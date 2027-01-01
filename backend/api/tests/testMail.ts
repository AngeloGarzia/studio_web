import type { MailSender, SendMailInput } from "../src/infra/mail.js";

const testOutbox: SendMailInput[] = [];

class TestMailSender implements MailSender {
  readonly enabled = true;
  async send(input: SendMailInput): Promise<void> {
    testOutbox.push(input);
  }
}

export function createTestMailSender(): MailSender {
  return new TestMailSender();
}

export function getTestMailOutbox(): SendMailInput[] {
  return testOutbox;
}

export function resetTestMailOutbox(): void {
  testOutbox.length = 0;
}
