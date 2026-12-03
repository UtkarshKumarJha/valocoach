import React from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';

// Loaded on demand: recharts is most of the page's JavaScript and only this tab draws a chart.
export default function Trends({ trends, session }) {
  if (!trends?.has_sufficient_data) return <p className="text-secondary text-muted bg-ink/50 rounded-lg p-4">{trends?.reason || 'Trends need at least 20 matches.'}</p>;
  const ht = trends.habit_trend;
  const last = trends.series.at(-1);
  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-body font-semibold text-fg mb-1">ACS per match <span className="text-secondary font-normal text-muted">(bright line = 10-match average)</span></h3>
        <div className="h-56" role="img" aria-label={`ACS over your last ${trends.series.length} matches. Latest 10-match average ${last?.acs_ma10}.`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={trends.series} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <XAxis dataKey="match_index" tick={{ fill: '#8fa7ae', fontSize: 13 }} />
              <YAxis tick={{ fill: '#8fa7ae', fontSize: 13 }} />
              <Tooltip contentStyle={{ background: '#112a33', border: '1px solid #24485a', fontSize: 14 }} />
              <Line type="monotone" dataKey="acs" stroke="#8fa7ae" strokeWidth={1} dot={false} name="ACS" />
              <Line type="monotone" dataKey="acs_ma10" stroke="#4fe3c1" strokeWidth={2.5} dot={false} name="10-match avg" />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="text-min text-muted">Oldest match on the left. Latest 10-match average: ACS {last?.acs_ma10}, K/D {last?.kd_ma10}.</p>
      </div>
      {ht && (
        <div className="space-y-1">
          <h3 className="text-body font-semibold text-fg">Is your key habit changing?</h3>
          {ht.verdict === 'not enough data' ? (
            <p className="text-secondary text-muted">{ht.reason}</p>
          ) : (
            <p className="text-secondary text-fg/85">
              Older half of matches {ht.older.rate_pct}% ({ht.older.k}/{ht.older.n}), newer half {ht.newer.rate_pct}% ({ht.newer.k}/{ht.newer.n}): <b className="text-fg">{ht.verdict}</b>.
            </p>
          )}
        </div>
      )}
      <p className="text-secondary text-muted">Long sessions: {session?.has_sufficient_data ? session.finding : session?.reason || 'not enough data.'}</p>
    </div>
  );
}
