// Multiview 1 — Overview (left) + Subset/Detail (right), linked by a shared state.
// Data: weekly Google Trends scores per state -> averaged into one national series per topic.

const TOPICS = ["ChatGPT", "Claude", "Gemini", "Grok", "DeepSeek"];
const css = getComputedStyle(document.querySelector(".viz-root"));
const color = d3.scaleOrdinal()
  .domain(TOPICS)
  .range(TOPICS.map((_, i) => css.getPropertyValue(`--series-${i + 1}`).trim()));
const AVG_COLOR = css.getPropertyValue("--avg").trim();
const fmtDate = d3.utcFormat("%b %d, %Y");

// ---------- shared state: every interaction updates this, then calls render() ----------
const state = {
  selected: new Set(),   // selected topics
  xDomain: null,         // visible time window [Date, Date]
  sqrt: false,           // y-scale type
  hover: null,           // topic hovered in overview
};

// ---------- sizes (viewBox units; SVGs scale to their container) ----------
const OV = { w: 820, h: 380, m: { t: 12, r: 70, b: 30, l: 48 } };
const CX = { w: 820, h: 70,  m: { t: 6,  r: 70, b: 22, l: 48 } };
const DT = { w: 560, h: 500, m: { t: 12, r: 110, b: 30, l: 44 } };

d3.csv("data/trends_common_2023-11.csv", d3.autoType).then(raw => {
  // ---- 1. reshape: average across states for each week ----
  const byWeek = d3.rollups(raw, rows => {
    const o = {};
    TOPICS.forEach(t => (o[t] = d3.mean(rows, r => r[t])));
    return o;
  }, d => +d.Week);
  byWeek.sort((a, b) => a[0] - b[0]);
  const dates = byWeek.map(([t]) => new Date(t));
  const series = TOPICS.map(topic => ({
    topic,
    values: byWeek.map(([t, o]) => ({ date: new Date(t), value: o[topic] })),
  }));
  const fullDomain = d3.extent(dates);
  state.xDomain = fullDomain.slice();

  buildOverview(series, dates, fullDomain);
  buildDetail(series, dates);
  buildChips();
  d3.select("#unselect-all").on("click", () => { state.selected.clear(); render(); });
  d3.select("#sqrt").on("change", e => { state.sqrt = e.target.checked; render(); });
  render();
});

// ---------- helpers ----------
const yScaleFor = (max, h) =>
  (state.sqrt ? d3.scaleSqrt() : d3.scaleLinear()).domain([0, max]).nice().range([h, 0]);

function nearestIndex(dates, x0) {
  const i = d3.bisector(d => d).center(dates, x0);
  return Math.max(0, Math.min(dates.length - 1, i));
}

const tooltip = d3.select("#tooltip");
function showTooltip(event, title, rows) {
  tooltip.attr("hidden", null).html(
    `<strong>${title}</strong>` +
    rows.map(r => `<div class="row"><span class="sw" style="background:${r.color}"></span>${r.label}<span class="val">${r.value.toFixed(1)}</span></div>`).join("")
  );
  const node = tooltip.node(), pad = 14;
  let x = event.clientX + pad, y = event.clientY + pad;
  if (x + node.offsetWidth > window.innerWidth) x = event.clientX - node.offsetWidth - pad;
  if (y + node.offsetHeight > window.innerHeight) y = event.clientY - node.offsetHeight - pad;
  tooltip.style("left", x + "px").style("top", y + "px");
}
const hideTooltip = () => tooltip.attr("hidden", true);

function toggleTopic(t) {
  state.selected.has(t) ? state.selected.delete(t) : state.selected.add(t);
  render();
}

// =====================================================================
// OVERVIEW (left): all topics, x-zoom/pan, brushable context strip
// =====================================================================
let renderOverview;
function buildOverview(series, dates, fullDomain) {
  const iw = OV.w - OV.m.l - OV.m.r, ih = OV.h - OV.m.t - OV.m.b;
  const svg = d3.select("#overview").attr("viewBox", `0 0 ${OV.w} ${OV.h}`);
  const g = svg.append("g").attr("transform", `translate(${OV.m.l},${OV.m.t})`);
  svg.append("defs").append("clipPath").attr("id", "clip-ov")
    .append("rect").attr("width", iw).attr("height", ih);

  const x0 = d3.scaleUtc().domain(fullDomain).range([0, iw]); // base scale for zoom
  const yMax = d3.max(series, s => d3.max(s.values, d => d.value));

  const gridG = g.append("g").attr("class", "grid");
  const xAxisG = g.append("g").attr("class", "axis").attr("transform", `translate(0,${ih})`);
  const yAxisG = g.append("g").attr("class", "axis");
  g.append("text").attr("class", "axis-title").attr("transform", "rotate(-90)")
    .attr("x", -ih / 2).attr("y", -36).attr("text-anchor", "middle").text("Avg. search interest");

  const plot = g.append("g").attr("clip-path", "url(#clip-ov)");
  const lines = plot.selectAll(".topic-line").data(series).join("path")
    .attr("class", "topic-line").attr("stroke", d => color(d.topic));
  const hits = plot.selectAll(".hit-line").data(series).join("path").attr("class", "hit-line");
  const labels = g.selectAll(".end-label").data(series).join("text").attr("class", "end-label");

  const cross = g.append("line").attr("class", "crosshair").attr("y1", 0).attr("y2", ih).style("display", "none");
  const dots = g.selectAll(".dot").data(series).join("circle")
    .attr("class", "dot").attr("r", 4).attr("fill", d => color(d.topic)).style("display", "none");

  // ---- context strip with brush (acts as the horizontal scrollbar) ----
  const cw = CX.w - CX.m.l - CX.m.r, ch = CX.h - CX.m.t - CX.m.b;
  const csvg = d3.select("#context").attr("viewBox", `0 0 ${CX.w} ${CX.h}`);
  const cg = csvg.append("g").attr("transform", `translate(${CX.m.l},${CX.m.t})`);
  const cx = d3.scaleUtc().domain(fullDomain).range([0, cw]);
  const cy = d3.scaleLinear().domain([0, yMax]).range([ch, 0]);
  cg.selectAll("path").data(series).join("path")
    .attr("fill", "none").attr("stroke", d => color(d.topic)).attr("stroke-width", 1.2)
    .attr("d", d => d3.line().x(p => cx(p.date)).y(p => cy(p.value))(d.values));
  cg.append("g").attr("class", "axis").attr("transform", `translate(0,${ch})`)
    .call(d3.axisBottom(cx).ticks(d3.utcMonth.every(6)).tickFormat(d3.utcFormat("%b %Y")));

  // ---- zoom (x only) <-> brush, kept in sync ----
  const zoom = d3.zoom()
    .scaleExtent([1, 30])
    .translateExtent([[0, 0], [iw, ih]])
    .extent([[0, 0], [iw, ih]])
    .filter(e => !e.button) // allow wheel + left-drag
    .on("zoom", e => {
      if (e.sourceEvent && e.sourceEvent.type === "brush") return;
      state.xDomain = e.transform.rescaleX(x0).domain();
      brushG.call(brush.move, state.xDomain.map(cx));
      render();
    });

  const brush = d3.brushX().extent([[0, 0], [cw, ch]])
    .on("brush end", e => {
      if (!e.sourceEvent || e.sourceEvent.type === "zoom") return;
      const s = e.selection || cx.range();
      state.xDomain = s.map(cx.invert);
      const k = iw / (s[1] - s[0]);
      svg.call(zoom.transform, d3.zoomIdentity.scale(k).translate(-s[0] * (iw / cw), 0));
      render();
    });
  const brushG = cg.append("g").attr("class", "brush").call(brush).call(brush.move, cx.range());

  // zoom listens on the whole overview SVG (wheel + drag); clicks on lines still fire
  svg.call(zoom).on("dblclick.zoom", null);
  d3.select("#reset-zoom").on("click", () => {
    svg.transition().duration(400).call(zoom.transform, d3.zoomIdentity);
  });

  // ---- hover crosshair + line interactions ----
  let x = x0.copy(), y = yScaleFor(yMax, ih);
  svg.on("pointermove", e => {
    const [mx, my] = d3.pointer(e, g.node());
    if (mx < 0 || mx > iw || my < 0 || my > ih) { cross.style("display", "none"); dots.style("display", "none"); hideTooltip(); return; }
    const i = nearestIndex(dates, x.invert(mx));
    const px = x(dates[i]);
    cross.style("display", null).attr("x1", px).attr("x2", px);
    dots.style("display", null).attr("cx", px).attr("cy", d => y(d.values[i].value));
    const rows = series.map(s => ({ label: s.topic, color: color(s.topic), value: s.values[i].value }))
      .sort((a, b) => b.value - a.value);
    showTooltip(e, "Week of " + fmtDate(dates[i]), rows);
  }).on("pointerleave", () => { cross.style("display", "none"); dots.style("display", "none"); hideTooltip(); });

  hits.on("click", (e, d) => toggleTopic(d.topic))
    .on("pointerenter", (e, d) => { state.hover = d.topic; render(); })
    .on("pointerleave", () => { state.hover = null; render(); });

  renderOverview = () => {
    x = x0.copy().domain(state.xDomain);
    y = yScaleFor(yMax, ih);
    const line = d3.line().x(d => x(d.date)).y(d => y(d.value)).curve(d3.curveMonotoneX);

    xAxisG.call(d3.axisBottom(x).ticks(7));
    yAxisG.call(d3.axisLeft(y).ticks(6));
    gridG.call(d3.axisLeft(y).ticks(6).tickSize(-iw).tickFormat(""));

    const anySel = state.selected.size > 0;
    lines.attr("d", d => line(d.values))
      .classed("faded", d => anySel && !state.selected.has(d.topic))
      .classed("hovered", d => d.topic === state.hover);
    hits.attr("d", d => line(d.values));

    // end labels at the last visible point (direct labeling)
    const iEnd = nearestIndex(dates, state.xDomain[1]);
    const ends = series.map(s => ({ topic: s.topic, y: y(s.values[iEnd].value) }));
    // simple collision avoidance
    ends.sort((a, b) => a.y - b.y);
    for (let k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 12);
    labels.data(ends, d => d.topic).attr("x", iw + 6).attr("y", d => d.y + 4).text(d => d.topic)
      .style("opacity", d => (anySel && !state.selected.has(d.topic) ? 0.35 : 1));
  };
}

// =====================================================================
// DETAIL (right): selected topics vs. average of the unselected ones
// =====================================================================
let renderDetail;
function buildDetail(series, dates) {
  const iw = DT.w - DT.m.l - DT.m.r, ih = DT.h - DT.m.t - DT.m.b;
  const svg = d3.select("#detail").attr("viewBox", `0 0 ${DT.w} ${DT.h}`);
  const g = svg.append("g").attr("transform", `translate(${DT.m.l},${DT.m.t})`);
  svg.append("defs").append("clipPath").attr("id", "clip-dt")
    .append("rect").attr("width", iw).attr("height", ih);

  const gridG = g.append("g").attr("class", "grid");
  const xAxisG = g.append("g").attr("class", "axis").attr("transform", `translate(0,${ih})`);
  const yAxisG = g.append("g").attr("class", "axis");
  const plot = g.append("g").attr("clip-path", "url(#clip-dt)");
  const labelG = g.append("g");
  const cross = g.append("line").attr("class", "crosshair").attr("y1", 0).attr("y2", ih).style("display", "none");
  const dotG = g.append("g");

  let current = [], x, y;

  svg.on("pointermove", e => {
    const [mx, my] = d3.pointer(e, g.node());
    if (!x || mx < 0 || mx > iw || my < 0 || my > ih) { cross.style("display", "none"); dotG.selectAll("*").remove(); hideTooltip(); return; }
    const i = nearestIndex(dates, x.invert(mx));
    const px = x(dates[i]);
    cross.style("display", null).attr("x1", px).attr("x2", px);
    dotG.selectAll("circle").data(current).join("circle").attr("class", "dot").attr("r", 4)
      .attr("fill", d => d.color).attr("cx", px).attr("cy", d => y(d.values[i].value));
    showTooltip(e, "Week of " + fmtDate(dates[i]),
      current.map(s => ({ label: s.label, color: s.color, value: s.values[i].value })));
  }).on("pointerleave", () => { cross.style("display", "none"); dotG.selectAll("*").remove(); hideTooltip(); });

  renderDetail = () => {
    const sel = series.filter(s => state.selected.has(s.topic));
    const unsel = series.filter(s => !state.selected.has(s.topic));

    // build the lines to draw: one per selected topic + the avg of the rest
    const avgOf = group => dates.map((date, i) => ({ date, value: d3.mean(group, s => s.values[i].value) }));
    current = sel.map(s => ({ label: s.topic, color: color(s.topic), values: s.values, avg: false }));
    if (unsel.length) {
      const label = sel.length === 0 ? "Avg. of all topics" : `Avg. of other ${unsel.length}`;
      current.push({ label, color: AVG_COLOR, values: avgOf(unsel), avg: true });
    }

    d3.select("#detail-hint").text(
      sel.length === 0 ? "no topic selected — showing the average of all topics"
      : unsel.length === 0 ? "all topics selected — nothing left to average"
      : `${sel.map(s => s.topic).join(", ")} vs. the other ${unsel.length}`
    );

    // same time window as the overview; y fits only the visible data
    x = d3.scaleUtc().domain(state.xDomain).range([0, iw]);
    const visible = v => v.date >= state.xDomain[0] && v.date <= state.xDomain[1];
    const yMax = d3.max(current, s => d3.max(s.values.filter(visible), d => d.value)) || 1;
    y = yScaleFor(yMax, ih);
    const line = d3.line().x(d => x(d.date)).y(d => y(d.value)).curve(d3.curveMonotoneX);

    xAxisG.call(d3.axisBottom(x).ticks(5));
    yAxisG.transition().duration(250).call(d3.axisLeft(y).ticks(6));
    gridG.transition().duration(250).call(d3.axisLeft(y).ticks(6).tickSize(-iw).tickFormat(""));

    plot.selectAll("path").data(current, d => d.label).join("path")
      .attr("class", d => (d.avg ? "avg-line" : "topic-line"))
      .attr("stroke", d => d.color)
      .attr("d", d => line(d.values));

    // direct end labels
    const iEnd = nearestIndex(dates, state.xDomain[1]);
    const ends = current.map(s => ({ label: s.label, y: y(s.values[iEnd].value) })).sort((a, b) => a.y - b.y);
    for (let k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 12);
    labelG.selectAll("text").data(ends, d => d.label).join("text")
      .attr("class", "end-label").attr("x", iw + 6).attr("y", d => d.y + 4).text(d => d.label);

    // legend
    d3.select("#detail-legend").selectAll(".item").data(current, d => d.label).join("span")
      .attr("class", "item")
      .html(d => `<span class="key ${d.avg ? "dashed" : ""}" style="--c:${d.color}"></span>${d.label}`);
  };
}

// =====================================================================
// TOPIC CHIPS (bottom)
// =====================================================================
function buildChips() {
  d3.select("#chips").selectAll("button").data(TOPICS).join("button")
    .attr("class", "chip").style("--c", d => color(d))
    .html(d => `<span class="swatch"></span>${d}`)
    .on("click", (e, d) => toggleTopic(d))
    .on("pointerenter", (e, d) => { state.hover = d; render(); })
    .on("pointerleave", () => { state.hover = null; render(); });
}

function render() {
  renderOverview();
  renderDetail();
  d3.selectAll(".chip").classed("selected", d => state.selected.has(d));
}
