import type { MessageInfo, RecordTarget, TableQuery } from "../model";

export function activeMessage(
  messages: MessageInfo[],
  selected: number,
): number | undefined {
  const singletons = messages.some(
    (message) => message.known && message.count === 1,
  );
  if (selected === -1 && singletons) return -1;
  return (
    messages.find((message) => message.id === selected)?.id ??
    messages.find((message) => message.count !== 1 || !message.known)?.id ??
    (singletons ? -1 : undefined)
  );
}

export function messageQuery(
  query: TableQuery,
  active: number | undefined,
  developer: boolean,
  pending?: RecordTarget,
): TableQuery {
  return {
    ...query,
    message: active ?? -1,
    developer,
    page: 0,
    filters: {},
    timestamp: undefined,
    target: pending && pending.message === active ? pending.record : undefined,
  };
}
