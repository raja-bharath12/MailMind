"use client";

import {
  Bar,
  BarChart,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis
} from "recharts";

const PIE_COLORS = ["#0F6E5C", "#E7AA48", "#89A1DE"];

export default function TodayRightCharts({
  typeData,
  weekBars,
  completedThisWeek,
  onOpenInsights,
  onSelectCategory
}: {
  typeData: Array<{ key: string; name: string; value: number; pct: number }>;
  weekBars: Array<{ day: string; count: number }>;
  completedThisWeek: number;
  onOpenInsights: () => void;
  onSelectCategory?: (key: string) => void;
}) {
  const totalTypes = typeData.reduce((s, d) => s + d.value, 0);
  const nonZeroTypes = typeData.filter((d) => d.value > 0);
  const maxBar = Math.max(1, ...weekBars.map((b) => b.count));

  return (
    <div className="today-charts-col">
      <section className="v2-card" aria-label="Tasks by type">
        <div className="v2-card-head">
          <h3>Tasks by type</h3>
          <button type="button" className="rail-link" onClick={onOpenInsights}>Insights</button>
        </div>
        {totalTypes === 0 ? (
          <p className="v2-empty-sm">No tasks yet. Sync Gmail or add a reminder.</p>
        ) : (
          <div className="v2-pie-row">
            <div className="v2-pie-box">
              <ResponsiveContainer width="100%" height={132}>
                <PieChart>
                  <Pie
                    data={nonZeroTypes}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    outerRadius={56}
                    stroke="none"
                    isAnimationActive={false}
                    onClick={(entry) => {
                      const k = (entry as { payload?: { key?: string } })?.payload?.key;
                      if (k && onSelectCategory) onSelectCategory(k);
                    }}
                  >
                    {nonZeroTypes.map((d) => {
                      const colorIdx = typeData.findIndex((t) => t.key === d.key);
                      return <Cell key={d.key} fill={PIE_COLORS[colorIdx % PIE_COLORS.length]} cursor="pointer" />;
                    })}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="v2-pie-legend">
              {typeData.map((d, idx) => (
                <div key={d.key} className="v2-legend-item">
                  <i style={{ background: PIE_COLORS[idx % PIE_COLORS.length] }} />
                  <span>{d.name} {d.pct}%</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="v2-card" aria-label="Completed this week">
        <div className="v2-card-head">
          <h3>Completed this week: {completedThisWeek}</h3>
        </div>
        <div className="v2-bar-box">
          <ResponsiveContainer width="100%" height={148}>
            <BarChart data={weekBars} margin={{ top: 20, right: 4, left: 4, bottom: 0 }}>
              <XAxis
                dataKey="day"
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11.5, fill: "var(--text-muted)" }}
              />
              <Tooltip />
              <Bar
                dataKey="count"
                name="Completed"
                fill="#0F6E5C"
                radius={[6, 6, 3, 3]}
                isAnimationActive={false}
                background={{ fill: "transparent" }}
                maxBarSize={32}
              >
                {weekBars.map((b, idx) => (
                  <Cell key={idx} fill={b.count > 0 ? "#0F6E5C" : "var(--border)"} opacity={b.count > 0 ? 1 : 0.45} />
                ))}
                <LabelList
                  dataKey="count"
                  position="top"
                  formatter={(v) => (Number(v) > 0 ? String(v) : maxBar === 1 ? "0" : "")}
                  fontSize={11}
                  fill="var(--text-muted)"
                />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>
    </div>
  );
}
