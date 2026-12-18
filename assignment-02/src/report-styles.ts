// Shared styles for generated interview reports.
export const reportStyles = `
:root {
  color-scheme: light;
  --ink: #14243a;
  --muted: #526277;
  --accent: #24645b;
  --line: #dce4ea;
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: #f2f5f7;
  color: var(--ink);
  font:
    16px/1.65 system-ui,
    sans-serif;
}
main {
  max-width: 1080px;
  margin: auto;
  padding: 36px 24px 70px;
}
header {
  background: var(--ink);
  color: #fff;
  padding: 35px;
  border-radius: 18px;
  margin-bottom: 26px;
}
h1 {
  font-size: 2.2rem;
  margin: 4px 0 10px;
  line-height: 1.2;
}
h2 {
  font-size: 1.5rem;
}
header p {
  color: #cbd9e7;
}
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.15em;
  font-size: 0.75rem;
  font-weight: 700;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 12px;
}
.metric,
.card {
  background: white;
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 22px;
  margin-bottom: 18px;
}
.metric strong {
  display: block;
  font-size: 1.7rem;
  color: var(--accent);
}
.metric span,
.meta {
  color: var(--muted);
  font-size: 0.88rem;
}
.badge {
  display: inline-block;
  font-size: 0.76rem;
  border-radius: 20px;
  background: #edf4f2;
  color: var(--accent);
  padding: 3px 10px;
  font-weight: 700;
}
.warning {
  color: #8a321d;
  background: #fff1e8;
  padding: 12px;
  border-radius: 8px;
}
.answer {
  white-space: pre-wrap;
  background: #f5f7fa;
  padding: 15px;
  border-left: 3px solid #a8bac8;
  border-radius: 4px;
}
blockquote {
  margin: 12px 0;
  padding: 10px 16px;
  border-left: 3px solid var(--accent);
  background: #edf5f2;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
}
td,
th {
  padding: 9px;
  text-align: left;
  border-bottom: 1px solid var(--line);
}
p {
  overflow-wrap: anywhere;
}
.practice li {
  margin-bottom: 12px;
}
footer {
  color: var(--muted);
  font-size: 0.8rem;
}
@media (max-width: 600px) {
  main {
    padding: 16px;
  }
  header {
    padding: 22px;
  }
  h1 {
    font-size: 1.7rem;
  }
}
@media print {
  body {
    background: white;
  }
  main {
    padding: 0;
  }
  .card {
    break-inside: avoid;
  }
  header {
    border-radius: 0;
  }
}
`;
