import { useEffect, useRef, useState } from "react";
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Download,
  ListCollapse,
  Search,
} from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import type {
  DocumentSummary,
  ExportQuery,
  TablePage,
  TableQuery,
} from "../model";
import type { DocumentClient } from "../document/client";
import { displayCell, fieldTooltip } from "./format";
import { FIT_EPOCH } from "../protocol/time";
import { dateInputValue } from "./date-filter";
import { SingleEntryMessages } from "./SingleEntryMessages";
import { TableScroll } from "./TableScroll";
import { PageNumber } from "./PageNumber";
import { activeMessage, messageQuery } from "./message-navigation";
import {
  IconButton,
  navigateTabs,
  readPreference,
  savePreference,
} from "./controls";

function FilterValues({
  client,
  message,
  developer,
  field,
  checked,
  onToggle,
}: {
  client: DocumentClient;
  message: number;
  developer: boolean;
  field: string;
  checked: string[];
  onToggle: (value: string, checked: boolean) => void;
}) {
  const [options, setOptions] = useState<string[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setOptions(undefined);
    setError("");
    client
      .request<string[]>(
        { kind: "filter-options", message, developer, field },
        controller.signal,
      )
      .then((values) => {
        if (!controller.signal.aborted) setOptions(values);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [client, message, developer, field]);
  if (error) return <span role="alert">{error}</span>;
  if (!options) return <span role="status">Loading values...</span>;
  return (
    <div className="filter-values">
      {options.map((value) => (
        <label key={value}>
          <input
            type="checkbox"
            checked={checked.includes(value)}
            onChange={(event) => onToggle(value, event.currentTarget.checked)}
          />
          {value}
        </label>
      ))}
    </div>
  );
}

export function Messages({
  client,
  summary,
  developer,
  download,
  target,
  active: visible,
}: {
  client: DocumentClient;
  summary: DocumentSummary;
  developer: boolean;
  download: (query: ExportQuery) => void;
  target?: { message: number; record: number };
  active: boolean;
}) {
  const [selected, setSelected] = useState(
    summary.messages.some((m) => m.id === 20)
      ? 20
      : (summary.messages.find((m) => m.known && m.count > 1)?.id ?? -1),
  );
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState<TableQuery>({
    message: selected,
    developer,
    page: 0,
    size: readPreference(
      "messagePageSize",
      20,
      (v): v is number =>
        typeof v === "number" && [10, 20, 50, 100, 1000].includes(v),
    ),
  });
  const [data, setData] = useState<TablePage>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const [searchDate, setSearchDate] = useState(
    dateInputValue(summary.startTimestamp),
  );
  const [time, setTime] = useState("00:00:00");
  const pendingTarget = useRef<{ message: number; record: number } | undefined>(
    undefined,
  );
  const messages = summary.messages
    .filter((m) => developer || m.known)
    .filter((m) =>
      `${m.name} ${m.id}`.toLowerCase().includes(search.toLowerCase()),
    );
  const singletons = messages.filter((m) => m.count === 1 && m.known);
  const separate = messages.filter((m) => m.count !== 1 || !m.known);
  const active = activeMessage(messages, selected);
  useEffect(() => {
    const pending = pendingTarget.current;
    setQuery((q) => messageQuery(q, active, developer, pending));
    setData(undefined);
    setError("");
    if (active === undefined || active === -1) setLoading(false);
    pendingTarget.current = undefined;
  }, [active, developer]);
  useEffect(() => {
    if (target) {
      setExpanded(true);
      pendingTarget.current = target.message === active ? undefined : target;
      setSearch("");
      setSelected(target.message);
      setQuery((q) => ({
        ...q,
        message: target.message,
        target: target.record,
        page: 0,
        filters: {},
        timestamp: undefined,
      }));
    }
  }, [target]);
  useEffect(() => {
    if (
      active === undefined ||
      active === -1 ||
      query.message !== active ||
      query.developer !== developer
    )
      return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    client
      .request<TablePage>({ kind: "table", query }, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setData(next);
      })
      .catch((error) => {
        if (error.name !== "AbortError") setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [client, query, active, developer]);
  useEffect(() => {
    if (
      !visible ||
      loading ||
      !selectedRow.current ||
      (query.target !== undefined && data?.selected !== query.target)
    )
      return;
    selectedRow.current.scrollIntoView({ block: "nearest", inline: "nearest" });
    selectedRow.current.focus({ preventScroll: true });
  }, [data, visible, loading, query.target]);
  const changePage = (page: number) =>
    setQuery((q) => ({ ...q, page, timestamp: undefined, target: undefined }));
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / query.size));
  return (
    <div className="viewer-messages message-tabs">
      <aside className="viewer-tab-navigation">
        <div className="viewer-message-search">
          <label>
            <Search size={16} />
            <input
              aria-label="Find a message type"
              placeholder="Find a message..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <span className="viewer-muted">{messages.length} message types</span>
        </div>
        <div
          className="viewer-tab-list"
          role="tablist"
          aria-label="Message types"
          aria-orientation="vertical"
          onKeyDown={navigateTabs}
        >
          {singletons.length > 0 && (
            <div
              className="single-entry-navigation"
              data-selected={active === -1}
            >
              <IconButton
                title={
                  expanded
                    ? "Collapse single-entry messages"
                    : "Expand single-entry messages"
                }
                aria-expanded={expanded}
                aria-controls="single-entry-navigation-items"
                onClick={() => {
                  if (expanded && singletons.some((m) => m.id === selected))
                    setSelected(-1);
                  setExpanded((value) => !value);
                }}
              >
                <ListCollapse size={16} />
              </IconButton>
              <button
                className="viewer-tab"
                role="tab"
                id="message-singletons"
                tabIndex={active === -1 ? 0 : -1}
                aria-controls="message-panel"
                aria-selected={active === -1}
                onClick={() => setSelected(-1)}
              >
                <span className="viewer-tab-label">Single-entry messages</span>
                <span
                  className="viewer-tab-count"
                  title={`Message IDs: ${singletons.map((message) => message.id).join(", ")}`}
                >
                  {singletons.length}
                </span>
              </button>
            </div>
          )}
          <div
            className="single-entry-navigation-items"
            id="single-entry-navigation-items"
            hidden={!expanded}
          >
            {singletons.map((message) => (
              <button
                className="viewer-tab"
                role="tab"
                tabIndex={active === message.id ? 0 : -1}
                id={`message-${message.id}`}
                aria-controls="message-panel"
                aria-selected={active === message.id}
                key={message.id}
                onClick={() => setSelected(message.id)}
              >
                <span className="viewer-tab-label">{message.name}</span>
                <span
                  className="viewer-tab-count"
                  title={`Message ID: ${message.id}`}
                >
                  1
                </span>
              </button>
            ))}
          </div>
          {separate.map((message) => (
            <button
              className="viewer-tab"
              role="tab"
              tabIndex={active === message.id ? 0 : -1}
              id={`message-${message.id}`}
              aria-controls="message-panel"
              aria-selected={active === message.id}
              key={message.id}
              onClick={() => setSelected(message.id)}
            >
              <span className="viewer-tab-label">{message.name}</span>
              <span
                className="viewer-tab-count"
                title={`Message ID: ${message.id}`}
              >
                {message.count.toLocaleString()}
              </span>
            </button>
          ))}
        </div>
      </aside>
      <div className="viewer-tab-panels">
        <section
          className="viewer-tab-panel viewer-message-table"
          id="message-panel"
          role="tabpanel"
          aria-labelledby={
            active === undefined
              ? undefined
              : active === -1
                ? "message-singletons"
                : `message-${active}`
          }
        >
          {active === undefined ? (
            <p className="viewer-muted empty-table">No matching messages.</p>
          ) : active === -1 ? (
            <SingleEntryMessages
              client={client}
              summary={summary}
              developer={developer}
              visible={singletons.map((m) => m.id)}
              download={download}
            />
          ) : (
            <>
              <div className="viewer-message-heading">
                <div className="viewer-message-heading-content viewer-message-title">
                  <h3>
                    {messages.find((m) => m.id === active)?.name ?? "Messages"}
                  </h3>
                  <span className="viewer-message-row-count viewer-muted">
                    {data?.total.toLocaleString() ?? 0} rows
                  </span>
                </div>
                <IconButton
                  title="Download CSV"
                  disabled={!data || loading}
                  onClick={() =>
                    download({ format: "csv", message: active, developer })
                  }
                >
                  <Download size={16} />
                </IconButton>
              </div>
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <div className="viewer-message-body" aria-busy={loading}>
                <TableScroll>
                  <table>
                    <thead>
                      <tr>
                        {summary.sources.length > 1 && (
                          <th scope="col">Source file</th>
                        )}
                        {data?.fields.map((field) => (
                          <th key={field.key} title={fieldTooltip(field)}>
                            <span>
                              {field.name}
                              {field.units && (
                                <span className="units"> ({field.units})</span>
                              )}
                            </span>
                            {field.id === 253 && (
                              <Popover.Root>
                                <Popover.Trigger asChild>
                                  <IconButton title="Find timestamp">
                                    <Search size={12} />
                                  </IconButton>
                                </Popover.Trigger>
                                <Popover.Portal>
                                  <Popover.Content
                                    className="filter-popup"
                                    sideOffset={6}
                                  >
                                    <form
                                      className="viewer-timestamp-search"
                                      onSubmit={(event) => {
                                        event.preventDefault();
                                        const fields = new FormData(
                                          event.currentTarget,
                                        );
                                        const millis = Date.parse(
                                          `${fields.get("date")}T${fields.get("time")}`,
                                        );
                                        if (Number.isFinite(millis))
                                          setQuery((q) => ({
                                            ...q,
                                            timestamp:
                                              (millis - FIT_EPOCH) / 1000,
                                            target: undefined,
                                          }));
                                      }}
                                    >
                                      <label>
                                        Date
                                        <input
                                          type="date"
                                          name="date"
                                          aria-label="Timestamp date"
                                          value={searchDate}
                                          onChange={(event) =>
                                            setSearchDate(event.target.value)
                                          }
                                          required
                                        />
                                      </label>
                                      <label>
                                        Time (24h)
                                        <input
                                          type="text"
                                          name="time"
                                          aria-label="Timestamp time (24h)"
                                          placeholder="HH:mm:ss"
                                          pattern="([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,3})?)?"
                                          value={time}
                                          onChange={(event) =>
                                            setTime(event.target.value)
                                          }
                                          required
                                        />
                                      </label>
                                      <small className="viewer-muted">
                                        Local time
                                      </small>
                                      <button className="primary" type="submit">
                                        Find
                                      </button>
                                    </form>
                                  </Popover.Content>
                                </Popover.Portal>
                              </Popover.Root>
                            )}
                            {!field.bitmask &&
                              Object.keys(field.values ?? {}).length > 0 && (
                                <Popover.Root>
                                  <Popover.Trigger asChild>
                                    <IconButton title={`Filter ${field.name}`}>
                                      <Search size={12} />
                                    </IconButton>
                                  </Popover.Trigger>
                                  <Popover.Portal>
                                    <Popover.Content
                                      className="filter-popup"
                                      sideOffset={6}
                                    >
                                      <FilterValues
                                        client={client}
                                        message={data.message.id}
                                        developer={developer}
                                        field={field.key}
                                        checked={
                                          query.filters?.[field.key] ?? []
                                        }
                                        onToggle={(value, checked) =>
                                          setQuery((q) => ({
                                            ...q,
                                            page: 0,
                                            target: undefined,
                                            timestamp: undefined,
                                            filters: {
                                              ...q.filters,
                                              [field.key]: checked
                                                ? [
                                                    ...(q.filters?.[
                                                      field.key
                                                    ] ?? []),
                                                    value,
                                                  ]
                                                : (
                                                    q.filters?.[field.key] ?? []
                                                  ).filter((v) => v !== value),
                                            },
                                          }))
                                        }
                                      />
                                    </Popover.Content>
                                  </Popover.Portal>
                                </Popover.Root>
                              )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data?.rows.map((row) => (
                        <tr
                          key={row.index}
                          ref={
                            row.index === data.selected
                              ? selectedRow
                              : undefined
                          }
                          tabIndex={
                            row.index === data.selected ? -1 : undefined
                          }
                          data-record={row.index}
                          className={
                            row.index === data.selected ? "selected-row" : ""
                          }
                        >
                          {summary.sources.length > 1 && (
                            <td
                              className="source-file-cell"
                              title={
                                summary.sources[
                                  summary.subfiles[row.subfile].source ?? 0
                                ].filename
                              }
                            >
                              {
                                summary.sources[
                                  summary.subfiles[row.subfile].source ?? 0
                                ].filename
                              }
                            </td>
                          )}
                          {data.fields.map((field) => (
                            <td
                              key={field.key}
                              title={
                                developer
                                  ? `Record ${row.index}, byte ${row.offset}, file ${row.subfile + 1}`
                                  : undefined
                              }
                            >
                              {displayCell(
                                row.cells[field.key]?.[
                                  developer ? "raw" : "value"
                                ],
                                field,
                                developer,
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!data?.rows.length && (
                    <p className="viewer-muted empty-table">
                      {loading ? "Loading..." : "No matching records."}
                    </p>
                  )}
                </TableScroll>
                <div className="viewer-pagination-controls">
                  <span className="viewer-pagination-range">
                    {data?.total
                      ? `${data.page * data.size + 1}-${Math.min((data.page + 1) * data.size, data.total)}`
                      : "0-0"}
                  </span>
                  <div className="viewer-pagination-navigation">
                    <IconButton
                      title="First page"
                      disabled={!data || data.page === 0}
                      onClick={() => changePage(0)}
                    >
                      <ChevronFirst size={16} />
                    </IconButton>
                    <IconButton
                      title="Previous page"
                      disabled={!data || data.page === 0}
                      onClick={() => changePage(Math.max(0, data!.page - 1))}
                    >
                      <ChevronLeft size={16} />
                    </IconButton>
                    <PageNumber
                      page={data?.page ?? 0}
                      pages={pages}
                      disabled={!data || loading}
                      onChange={changePage}
                    />
                    <IconButton
                      title="Next page"
                      disabled={!data || data.page >= pages - 1}
                      onClick={() => changePage(data!.page + 1)}
                    >
                      <ChevronRight size={16} />
                    </IconButton>
                    <IconButton
                      title="Last page"
                      disabled={!data || data.page >= pages - 1}
                      onClick={() => changePage(pages - 1)}
                    >
                      <ChevronLast size={16} />
                    </IconButton>
                  </div>
                  <label className="viewer-pagination-size">
                    <span>Rows/page</span>
                    <select
                      aria-label="Rows per page"
                      value={query.size}
                      onChange={(event) => {
                        const size = Number(event.target.value);
                        savePreference("messagePageSize", size);
                        setQuery((q) => ({
                          ...q,
                          size,
                          page: 0,
                          timestamp: undefined,
                          target: undefined,
                        }));
                      }}
                    >
                      {[10, 20, 50, 100, 1000].map((size) => (
                        <option key={size}>{size}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
