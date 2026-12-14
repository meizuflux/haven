// Maps the household's persisted help reports onto the message thread. A report id is stable across
// retries, so polling replaces a sent bubble instead of adding a duplicate.
import type { ApiReport } from './api';
import { localMinute } from './time';
import type { Message } from './types';

/** A retry keeps the original client request id so the server treats it as the same help report. */
export function retryIdentity(message: Message) {
  return { body: message.body, retryId: message.id };
}

export function reportMessage(report: ApiReport): Message {
  return {
    id: report.client_request_id ?? report.id,
    body: report.message,
    at: localMinute(report.created_at),
    state: 'sent',
    assistanceStatus: report.status,
  };
}

export function mergeReportMessages(messages: Message[], reports: ApiReport[]): Message[] {
  const merged = new Map<string, Message>();
  // Keep unsent or failed messages; reports replace sent bullets so operator status changes and a
  // server-side reset are reflected after the next poll.
  for (const message of messages) if (message.state !== 'sent') merged.set(message.id, message);
  for (const report of [...reports].filter((item) => item.type === 'need_help').reverse()) {
    const message = reportMessage(report);
    merged.set(message.id, message);
  }
  return [...merged.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}
