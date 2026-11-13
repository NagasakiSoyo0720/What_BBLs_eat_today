// 服务器写路径构造（§6.5 讨论 API；§8.5 一切写经 data.write）。
// 纯函数：只拼路径字符串，不发起请求。

export const API_PREFIX = "/api/v1";

export interface InstancePath {
  scheduleId: string;
  logicalEntryId: string;
  entryDate: string;
}

function seg(value: string): string {
  return encodeURIComponent(value);
}

function dateQuery(entryDate: string): string {
  return `?date=${encodeURIComponent(entryDate)}`;
}

/** GET/PUT/DELETE /schedules/{id}/entries/{logical}/reflection?date= */
export function reflectionPath(p: InstancePath): string {
  return `${API_PREFIX}/schedules/${seg(p.scheduleId)}/entries/${seg(p.logicalEntryId)}/reflection${dateQuery(p.entryDate)}`;
}

/** GET/POST /schedules/{id}/entries/{logical}/messages?date= */
export function messagesPath(p: InstancePath): string {
  return `${API_PREFIX}/schedules/${seg(p.scheduleId)}/entries/${seg(p.logicalEntryId)}/messages${dateQuery(p.entryDate)}`;
}

/** GET/POST /messages/{id}/replies */
export function messageRepliesPath(messageId: string): string {
  return `${API_PREFIX}/messages/${seg(messageId)}/replies`;
}

/** DELETE /messages/{id} */
export function messagePath(messageId: string): string {
  return `${API_PREFIX}/messages/${seg(messageId)}`;
}
