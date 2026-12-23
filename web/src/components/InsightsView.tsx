"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import type { InsightsRange, InsightsResponse } from "@/lib/insights";
import { fmtDateOrDateTime } from "./format";
import type { AccountInfo } from "./types_ui";

const CATEGORY_COLORS = ["#3451D1", "#D97706", "#C92A2A", "#64748B"];
const STATUS_COLORS = ["#0B7A53", "#D97706", "#3451D1", "#C92A2A"];
const PROC_COLORS = ["#475569", "#94A3B8", "#D97706", "#0B7A53"];

export default function InsightsView({
  accounts,
  timeZone,
  onSelectTask
}: {
  accounts: AccountInfo[];
  timeZone: string;
  onSelectTask: (id: number) => void;
}) {
  const [range, setRange] = useState<InsightsRange>("month");
  const [account, setAccount] = useState<string>("");
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ label: string; ids: number[] } | null>(null);

  const loadInsights = useCallback(async () => {
    setLoading(true);
    setError(null);
    setDrill(null);
    try {
      const tzOffset = new Date().getTimezoneOffset();
      const params = new URLSearchParams({
        range,
        timezone: timeZone,
        tzOffset: String(tzOffset)
      });
      if (account) params.set("account", account);
      const res = await fetch(`/api/insights?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) {
        setError("Could not load insights right now.");
        return;
      }
      setData((await res.json()) as InsightsResponse);
    } catch {
      setError("Could not load insights right now.");
    } finally {
      setLoading(false);
    }
  }, [range, account, timeZone]);

  useEffect(() => {
    void loadInsights();
  }, [loadInsights]);

  const drillTasks = drill && data
    ? drill.ids.map((id) => data.tasksById[id]).filter((x): x is NonNullable<typeof x> => Boolean(x))
    : [];

  const totalCat = data ? data.byCategory.reduce((s, c) => s + c.value, 0) : 0;
  const totalStatus = data ? data.byStatus.reduce((s, c) => s + c.value, 0) : 0;
  const totalMailProc = data ? data.mailProcessing.reduce((s, c) => s + c.count, 0) : 0;
  const hasWeeklyData = data ? data.weeklyProgress.some((w) => w.onTime + w.late + w.missed > 0) : false;
  const hasUpcomingData = data ? data.upcomingWorkload.some((d) => d.count > 0) : false;
  const hasCompletionTrend = data ? data.completionTrend.some((w) => w.pct !== null) : false;
  const hasAccuracyTrend = data ? data.accuracyTrend.some((w) => w.pct !== null) : false;

  return (
    <section className="insights-page" aria-label="Insights">
      {/* Filters */}
      <div className="insights-filters">
        <div className="seg insights-seg" role="tablist" aria-label="Time range">
          {(["week", "month", "year"] as InsightsRange[]).map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={range === r}
              className={range === r ? "active" : ""}
              onClick={() => setRange(r)}
            >
              {r[0].toUpperCase() + r.slice(1)}
            </button>
          ))}
        </div>

        <select
          className="insights-select"
          aria-label="Filter by Gmail account"
          value={account}
          onChange={(e) => setAccount(e.target.value)}
        >
          <option value="">All accounts</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.email}>{a.email}</option>
          ))}
        </select>
      </div>

      {error && <div className="sync-banner error" role="alert">{error}</div>}
      {loading && !data && (
        <div className="empty-calm"><h3>Loading insights…</h3><p>Calculating stats from your saved data.</p></div>
      )}

      {data && (
        <>
          {/* 4 summary cards */}
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Completed this week</div>
              <div className="kpi-value">{data.summary.completedThisWeek}</div>
              <div className="kpi-sub">Since Monday</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">On-time %</div>
              <div className="kpi-value">
                {data.summary.onTimePct === null ? "—" : `${data.summary.onTimePct}%`}
              </div>
              <div className="kpi-sub">
                {data.summary.onTimePct === null ? "No timed completions yet" : "Done before deadline"}
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Missed</div>
              <div className="kpi-value kpi-missed">{data.summary.missedCount}</div>
              <div className="kpi-sub">Past due, still open</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Accuracy</div>
              <div className="kpi-value">
                {data.summary.accuracyPct === null ? "—" : `${data.summary.accuracyPct}%`}
              </div>
              <div className="kpi-sub">
                {data.summary.reviewedCount > 0
                  ? `From ${data.summary.reviewedCount} reviewed`
                  : "Rate tasks to track"}
              </div>
            </div>
          </div>

          {/* Drill-down task list when tapping any slice or bar */}
          {drill && (
            <div className="drill-box" role="region" aria-label={`Tasks for ${drill.label}`}>
              <div className="drill-head">
                <strong>{drill.label} ({drillTasks.length})</strong>
                <button type="button" className="icon-close" aria-label="Close list" onClick={() => setDrill(null)}>
                  &times;
                </button>
              </div>
              {drillTasks.length === 0 ? (
                <p className="insight-empty">No matching tasks recorded for this selection.</p>
              ) : (
                <div className="drill-list">
                  {drillTasks.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className="drill-row"
                      onClick={() => onSelectTask(t.id)}
                    >
                      <span className="drill-title">{t.title}</span>
                      <span className="drill-meta">
                        {t.statusLabel} · {fmtDateOrDateTime(t.deadlineMillis, t.hasTime, timeZone)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 7 Flat 2D Recharts cards */}
          <div className="charts-grid">
            {/* 1. Tasks by category (Pie) */}
            <article className="chart-card">
              <h3>Tasks by category</h3>
              <p className="chart-sub">Tap a slice to see matching tasks</p>
              {totalCat === 0 ? (
                <div className="insight-empty">No tasks in this period yet. Sync Gmail to get started.</div>
              ) : (
                <>
                  <div className="chart-wrap">
                    <ResponsiveContainer width="100%" height={220}>
                      <PieChart>
                        <Pie
                          data={data.byCategory.filter((c) => c.value > 0)}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          outerRadius={74}
                          isAnimationActive={false}
                          label={({ name, value }) => `${name}: ${value}`}
                          onClick={(entry) => {
                            const payload = (entry as { payload?: { name?: string; taskIds?: number[] } })?.payload;
                            if (payload && Array.isArray(payload.taskIds)) {
                              setDrill({ label: `Category · ${payload.name ?? ""}`, ids: payload.taskIds });
                            }
                          }}
                        >
                          {data.byCategory.filter((c) => c.value > 0).map((entry, idx) => (
                            <Cell key={entry.key} fill={CATEGORY_COLORS[idx % CATEGORY_COLORS.length]} cursor="pointer" />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="chart-text-legend">
                    {data.byCategory.map((c, idx) => (
                      <button
                        key={c.key}
                        type="button"
                        className="legend-btn"
                        onClick={() => setDrill({ label: `Category · ${c.name}`, ids: c.taskIds })}
                      >
                        <i style={{ background: CATEGORY_COLORS[idx % CATEGORY_COLORS.length] }} />
                        <span>{c.name}</span>
                        <strong>{c.value}</strong>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </article>

            {/* 2. Task status (Donut) */}
            <article className="chart-card">
              <h3>Task status</h3>
              <p className="chart-sub">Done on time, late, pending, or missed</p>
              {totalStatus === 0 ? (
                <div className="insight-empty">No task status data recorded for this period yet.</div>
              ) : (
                <>
                  <div className="chart-wrap">
                    <ResponsiveContainer width="100%" height={220}>
                      <PieChart>
                        <Pie
                          data={data.byStatus.filter((s) => s.value > 0)}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={44}
                          outerRadius={74}
                          isAnimationActive={false}
                          label={({ name, value }) => `${name}: ${value}`}
                          onClick={(entry) => {
                            const payload = (entry as { payload?: { name?: string; taskIds?: number[] } })?.payload;
                            if (payload && Array.isArray(payload.taskIds)) {
                              setDrill({ label: `Status · ${payload.name ?? ""}`, ids: payload.taskIds });
                            }
                          }}
                        >
                          {data.byStatus.filter((s) => s.value > 0).map((entry, idx) => (
                            <Cell key={entry.key} fill={STATUS_COLORS[idx % STATUS_COLORS.length]} cursor="pointer" />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="chart-text-legend">
                    {data.byStatus.map((s, idx) => (
                      <button
                        key={s.key}
                        type="button"
                        className="legend-btn"
                        onClick={() => setDrill({ label: `Status · ${s.name}`, ids: s.taskIds })}
                      >
                        <i style={{ background: STATUS_COLORS[idx % STATUS_COLORS.length] }} />
                        <span>{s.name}</span>
                        <strong>{s.value}</strong>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </article>

            {/* 3. Weekly progress (Stacked bar) */}
            <article className="chart-card chart-wide">
              <h3>Weekly progress</h3>
              <p className="chart-sub">On time, late, and missed tasks per week</p>
              {!hasWeeklyData ? (
                <div className="insight-empty">No completed or missed tasks recorded in these weeks yet.</div>
              ) : (
                <div className="chart-wrap">
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart
                      data={data.weeklyProgress}
                      onClick={(state) => {
                        const row = (state as { activePayload?: Array<{ payload?: { week: string; taskIds: number[] } }> } | null)
                          ?.activePayload?.[0]?.payload;
                        if (row) setDrill({ label: `Week of ${row.week}`, ids: row.taskIds });
                      }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="week" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="onTime" name="On time" stackId="a" fill="#0B7A53" isAnimationActive={false} />
                      <Bar dataKey="late" name="Late" stackId="a" fill="#D97706" isAnimationActive={false} />
                      <Bar dataKey="missed" name="Missed" stackId="a" fill="#C92A2A" isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </article>

            {/* 4. Upcoming workload (14-day Bar) */}
            <article className="chart-card chart-wide">
              <h3>Upcoming workload (next 14 days)</h3>
              <p className="chart-sub">Tap a day bar to inspect deadlines due that day</p>
              {!hasUpcomingData ? (
                <div className="insight-empty">No upcoming tasks scheduled in the next 14 days.</div>
              ) : (
                <div className="chart-wrap">
                  <ResponsiveContainer width="100%" height={230}>
                    <BarChart
                      data={data.upcomingWorkload}
                      onClick={(state) => {
                        const row = (state as { activePayload?: Array<{ payload?: { day: string; taskIds: number[] } }> } | null)
                          ?.activePayload?.[0]?.payload;
                        if (row) setDrill({ label: `Due ${row.day}`, ids: row.taskIds });
                      }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="day" tick={{ fontSize: 10, fill: "var(--text-muted)" }} interval={1} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                      <Tooltip />
                      <Bar dataKey="count" name="Tasks due" fill="#3451D1" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                        <LabelList dataKey="count" position="top" fontSize={10} fill="var(--text-secondary)" />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </article>

            {/* 5. Completion trend (Line) */}
            <article className="chart-card">
              <h3>Completion trend</h3>
              <p className="chart-sub">On-time completion % per week</p>
              {!hasCompletionTrend ? (
                <div className="insight-empty">Mark tasks Done to start tracking your weekly on-time percentage.</div>
              ) : (
                <div className="chart-wrap">
                  <ResponsiveContainer width="100%" height={220}>
                    <LineChart data={data.completionTrend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="week" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                      <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                      <Tooltip formatter={(val) => (val === null || val === undefined ? "No data" : `${val}%`)} />
                      <Line
                        type="monotone"
                        dataKey="pct"
                        name="On-time %"
                        stroke="#0B7A53"
                        strokeWidth={2.5}
                        connectNulls={false}
                        dot={{ r: 4 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </article>

            {/* 6. Accuracy trend (Line) */}
            <article className="chart-card">
              <h3>Accuracy trend</h3>
              <p className="chart-sub">Correct ÷ reviewed tasks per week</p>
              {!hasAccuracyTrend ? (
                <div className="insight-empty">
                  Tap <strong>Correct</strong>, <strong>Not important</strong>, or <strong>Fix date</strong> on tasks to measure real accuracy.
                </div>
              ) : (
                <div className="chart-wrap">
                  <ResponsiveContainer width="100%" height={220}>
                    <LineChart data={data.accuracyTrend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="week" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                      <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                      <Tooltip formatter={(val) => (val === null || val === undefined ? "No data" : `${val}%`)} />
                      <Line
                        type="monotone"
                        dataKey="pct"
                        name="Accuracy %"
                        stroke="#3451D1"
                        strokeWidth={2.5}
                        connectNulls={false}
                        dot={{ r: 4 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </article>

            {/* 7. Mail processing (Horizontal bar) */}
            <article className="chart-card chart-wide">
              <h3>Mail processing</h3>
              <p className="chart-sub">Real sync counts recorded since tracking began (past unrecorded syncs stay empty)</p>
              {totalMailProc === 0 ? (
                <div className="insight-empty">No sync runs recorded in this period yet. Click Sync Gmail to populate real counts.</div>
              ) : (
                <>
                  <div className="chart-wrap">
                    <ResponsiveContainer width="100%" height={210}>
                      <BarChart data={data.mailProcessing} layout="vertical" margin={{ left: 16, right: 32 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                        <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: "var(--text-muted)" }} />
                        <YAxis type="category" dataKey="stage" width={98} tick={{ fontSize: 12, fill: "var(--text)" }} />
                        <Tooltip />
                        <Bar dataKey="count" name="Emails" radius={[0, 4, 4, 0]} isAnimationActive={false}>
                          {data.mailProcessing.map((entry, idx) => (
                            <Cell key={entry.key} fill={PROC_COLORS[idx % PROC_COLORS.length]} />
                          ))}
                          <LabelList dataKey="count" position="right" fontSize={12} fill="var(--text)" />
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="chart-text-legend">
                    {data.mailProcessing.map((m, idx) => (
                      <span key={m.key} className="legend-btn static">
                        <i style={{ background: PROC_COLORS[idx % PROC_COLORS.length] }} />
                        <span>{m.stage}</span>
                        <strong>{m.count}</strong>
                      </span>
                    ))}
                  </div>
                </>
              )}
            </article>
          </div>
        </>
      )}
    </section>
  );
}
