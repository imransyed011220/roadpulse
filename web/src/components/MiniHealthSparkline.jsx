import { useId } from "react";

function pickStrokeColor(points, statusTag, fallbackScore) {
  const tag = String(statusTag || "").toLowerCase();
  if (tag.includes("severely") || tag.includes("needs repair")) return "#ef4444";
  if (tag.includes("degrading")) return "#f97316";
  if (tag.includes("improving") || tag.includes("performing")) return "#22c55e";

  const scores = points.map((p) => Number(p.score ?? 0));
  const last = scores.length ? scores[scores.length - 1] : Number(fallbackScore ?? 50);
  if (last >= 80) return "#22c55e";
  if (last >= 60) return "#eab308";
  if (last >= 40) return "#f97316";
  return "#ef4444";
}

export default function MiniHealthSparkline({
  timeline = [],
  statusTag = "",
  score = 0,
  width = 210,
  height = 64,
}) {
  const gradientId = useId().replace(/:/g, "");

  const points = (Array.isArray(timeline) ? timeline : [])
    .map((pt) => ({
      t: pt?.t || "",
      score: Math.max(0, Math.min(100, Number(pt?.score ?? 0))),
    }))
    .filter((pt) => Number.isFinite(pt.score));

  const padX = 10;
  const padTop = 8;
  const padBottom = 18;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const yFor = (val) => padTop + plotH * (1 - val / 100);
  const stroke = pickStrokeColor(points, statusTag, score);

  if (points.length <= 1) {
    const singleScore = points.length === 1 ? points[0].score : Math.max(0, Math.min(100, Number(score ?? 0)));
    const cy = yFor(singleScore);
    const cx = width / 2;
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block w-full overflow-visible"
        aria-label="Single road health observation"
      >
        <line
          x1={padX}
          y1={yFor(50)}
          x2={width - padX}
          y2={yFor(50)}
          stroke="#334155"
          strokeDasharray="3 3"
          strokeWidth={1}
        />
        <line
          x1={padX}
          y1={cy}
          x2={width - padX}
          y2={cy}
          stroke={stroke}
          strokeOpacity={0.35}
          strokeWidth={1.5}
        />
        <circle cx={cx} cy={cy} r={4.5} fill={stroke} stroke="#020617" strokeWidth={1.5} />
        <text
          x={width / 2}
          y={height - 3}
          textAnchor="middle"
          fill="#94a3b8"
          fontSize="9"
          fontWeight="600"
        >
          1st pass recorded
        </text>
      </svg>
    );
  }

  const coords = points.map((pt, idx) => ({
    x: padX + (idx / (points.length - 1)) * plotW,
    y: yFor(pt.score),
    score: pt.score,
  }));

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");

  const baselineY = padTop + plotH;
  const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${baselineY.toFixed(1)} L${coords[0].x.toFixed(1)},${baselineY.toFixed(1)} Z`;

  const first = coords[0];
  const last = coords[coords.length - 1];

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="block w-full overflow-visible"
      aria-label="Road health trend sparkline"
    >
      <defs>
        <linearGradient id={`spark-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.34" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
        </linearGradient>
      </defs>

      {/* Subtle 0/50/100 guide lines */}
      <line
        x1={padX}
        y1={yFor(80)}
        x2={width - padX}
        y2={yFor(80)}
        stroke="#22c55e"
        strokeOpacity={0.2}
        strokeDasharray="2 3"
        strokeWidth={1}
      />
      <line
        x1={padX}
        y1={yFor(40)}
        x2={width - padX}
        y2={yFor(40)}
        stroke="#ef4444"
        strokeOpacity={0.2}
        strokeDasharray="2 3"
        strokeWidth={1}
      />
      <line
        x1={padX}
        y1={baselineY}
        x2={width - padX}
        y2={baselineY}
        stroke="#1e293b"
        strokeWidth={1}
      />

      {/* Area fill & trend line */}
      <path d={areaPath} fill={`url(#spark-${gradientId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Start and End markers */}
      <circle cx={first.x} cy={first.y} r={3} fill="#94a3b8" stroke="#020617" strokeWidth={1} />
      <circle cx={last.x} cy={last.y} r={3.8} fill={stroke} stroke="#ffffff" strokeWidth={1.2} />

      {/* Minimal axis labels */}
      <text x={padX} y={height - 3} fill="#94a3b8" fontSize="9" fontWeight="600">
        Start
      </text>
      <text
        x={width - padX}
        y={height - 3}
        textAnchor="end"
        fill="#cbd5e1"
        fontSize="9"
        fontWeight="700"
      >
        Now
      </text>
    </svg>
  );
}
