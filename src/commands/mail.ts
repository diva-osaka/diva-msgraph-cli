import { Command } from 'commander';
import { MailService } from '../services/mail';
import * as fs from 'fs';
import * as path from 'path';
import { GraphCliError, handleError } from '../utils/errors';
import { formatMailList, formatMailDetail, formatAttachmentLines, attachmentKind } from '../utils/format';
import { resolveSavePath, formatSize } from '../utils/attachment';
import { FormatType, MailAttachment } from '../types';

async function loadChalk() {
  return (await import('chalk')).default;
}

async function loadOra() {
  return (await import('ora')).default;
}

export function createMailCommand(): Command {
  const mail = new Command('mail').description('Mail operations');

  mail
    .command('list')
    .description('List mail messages')
    .option('-n, --top <number>', 'Number of messages to show', '25')
    .option('--since <timespec>', 'Filter by time (last60min, last6hours, yesterday, today, last7days, or ISO date)')
    .option('--format <format>', 'Output format (table, json, text)', 'table')
    .action(async (options) => {
      const verbose = mail.parent?.opts().verbose;
      const ora = await loadOra();
      const spinner = ora('Fetching messages...').start();

      try {
        const mailService = new MailService();
        const messages = await mailService.listMessages({
          top: parseInt(options.top, 10),
          since: options.since,
        });
        spinner.stop();

        if (messages.length === 0) {
          const chalk = await loadChalk();
          console.log(chalk.yellow('No messages found.'));
          return;
        }

        const output = await formatMailList(messages, options.format as FormatType);
        console.log(output);
      } catch (error) {
        spinner.fail('Failed to fetch messages.');
        handleError(error, verbose);
        process.exitCode = 1;
      }
    });

  mail
    .command('read <messageId>')
    .description('Read a specific mail message')
    .option('--format <format>', 'Output format (text, json)', 'text')
    .action(async (messageId: string, options) => {
      const verbose = mail.parent?.opts().verbose;
      const ora = await loadOra();
      const spinner = ora('Fetching message...').start();

      try {
        const mailService = new MailService();
        const message = await mailService.readMessage(messageId);
        // hasAttachments is false for inline-only messages, so always ask.
        // A failure here must not hide the body that was already fetched.
        let attachments: MailAttachment[] | undefined;
        let attachmentError: unknown;
        try {
          attachments = await mailService.listAttachments(messageId);
        } catch (error) {
          attachmentError = error;
        }
        spinner.stop();
        if (attachmentError) {
          const chalk = await loadChalk();
          const reason = attachmentError instanceof Error ? attachmentError.message : String(attachmentError);
          console.error(chalk.yellow(`Warning: could not list attachments (${reason}).`));
        }

        const output = await formatMailDetail(message, options.format as FormatType, attachments);
        console.log(output);
      } catch (error) {
        spinner.fail('Failed to fetch message.');
        handleError(error, verbose);
        process.exitCode = 1;
      }
    });

  mail
    .command('attachments <messageId>')
    .description('List the attachments of a message, or save them with --save')
    .option('--save <dir>', 'Save file attachments into this directory (created if missing)')
    .option('--id <attachmentId>', 'Only this attachment')
    .option('--include-inline', 'Also save inline attachments (images embedded in the body)')
    .option('--max-size <mb>', 'Skip attachments larger than this many MB', '25')
    .option('--format <format>', 'Output format (text, json)', 'text')
    .action(async (messageId: string, options) => {
      const verbose = mail.parent?.opts().verbose;
      const ora = await loadOra();
      const spinner = ora('Fetching attachments...').start();

      try {
        const maxBytes = Number(options.maxSize) * 1024 * 1024;
        if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
          throw new GraphCliError('--max-size must be a positive number of MB.', 'InvalidOption');
        }

        const mailService = new MailService();
        let attachments = await mailService.listAttachments(messageId);
        if (options.id) {
          attachments = attachments.filter((a) => a.id === options.id);
          if (attachments.length === 0) {
            throw new GraphCliError('No attachment with that ID on this message.', 'AttachmentNotFound');
          }
        }

        if (!options.save) {
          spinner.stop();
          if (options.format === 'json') {
            console.log(JSON.stringify(attachments, null, 2));
          } else if (attachments.length === 0) {
            const chalk = await loadChalk();
            console.log(chalk.yellow('No attachments.'));
          } else {
            console.log(formatAttachmentLines(attachments).join('\n'));
          }
          return;
        }

        const dir = path.resolve(options.save);
        fs.mkdirSync(dir, { recursive: true });
        const taken = new Set(fs.readdirSync(dir).map((n) => n.toLowerCase()));

        const results: Array<{ name: string; status: 'saved' | 'skipped' | 'failed'; path?: string; size?: number; reason?: string }> = [];
        const skip = (a: MailAttachment, reason: string) =>
          results.push({ name: a.name, status: 'skipped', reason });
        const fail = (a: MailAttachment, reason: string) =>
          results.push({ name: a.name, status: 'failed', reason });

        for (const a of attachments) {
          if (attachmentKind(a) !== 'file') {
            skip(a, `${attachmentKind(a)} attachment (not a file)`);
            continue;
          }
          if (a.isInline && !options.includeInline && !options.id) {
            skip(a, 'inline (use --include-inline)');
            continue;
          }
          if ((a.size || 0) > maxBytes) {
            skip(a, `larger than ${options.maxSize} MB (${formatSize(a.size)})`);
            continue;
          }
          // One attachment that cannot be fetched must not stop the others,
          // and what was already saved still has to be reported.
          let full: MailAttachment;
          try {
            full = await mailService.getAttachment(messageId, a.id);
          } catch (fetchError) {
            fail(a, `could not fetch: ${fetchError instanceof Error ? fetchError.message : String(fetchError)}`);
            continue;
          }
          // An empty file has contentBytes === '', which is still valid content.
          if (typeof full.contentBytes !== 'string') {
            skip(a, 'no content returned');
            continue;
          }
          const data = Buffer.from(full.contentBytes, 'base64');
          if (data.length > maxBytes) {
            skip(a, `larger than ${options.maxSize} MB (${formatSize(data.length)})`);
            continue;
          }
          // One file that cannot be written must not stop the others.
          try {
            const target = resolveSavePath(dir, a.name, taken);
            fs.writeFileSync(target, data, { flag: 'wx' });
            results.push({ name: a.name, status: 'saved', path: target, size: data.length });
          } catch (writeError) {
            fail(a, `could not write: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
          }
        }
        spinner.stop();

        if (options.format === 'json') {
          console.log(JSON.stringify(results, null, 2));
        } else if (results.length === 0) {
          const chalk = await loadChalk();
          console.log(chalk.yellow('No attachments.'));
        } else {
          for (const r of results) {
            console.log(
              r.status === 'saved'
                ? `saved    ${r.path}  (${formatSize(r.size || 0)})`
                : `${r.status.padEnd(8)} ${r.name}  - ${r.reason}`
            );
          }
        }
        if (results.some((r) => r.status === 'failed')) {
          process.exitCode = 1;
        }
      } catch (error) {
        spinner.fail('Failed to fetch attachments.');
        handleError(error, verbose);
        process.exitCode = 1;
      }
    });

  mail
    .command('send')
    .description('Send a mail message')
    .requiredOption('-t, --to <addresses>', 'Recipient email addresses (comma-separated)')
    .requiredOption('-s, --subject <subject>', 'Mail subject')
    .option('-b, --body <body>', 'Mail body', '')
    .option('--html', 'Send body as HTML')
    .action(async (options) => {
      const verbose = mail.parent?.opts().verbose;
      const chalk = await loadChalk();
      const ora = await loadOra();
      const spinner = ora('Sending message...').start();

      try {
        const toAddresses = options.to.split(',').map((a: string) => a.trim());
        const contentType = options.html ? 'html' : 'text';

        const mailService = new MailService();
        await mailService.sendMessage(toAddresses, options.subject, options.body, contentType);
        spinner.succeed(chalk.green('Message sent successfully.'));
      } catch (error) {
        spinner.fail('Failed to send message.');
        handleError(error, verbose);
        process.exitCode = 1;
      }
    });

  return mail;
}
