:root {
  --bg: #f4f6fb;
  --card: #ffffff;
  --text: #111827;
  --muted: #6b7280;
  --border: #cbd5e1;
  --group-divider: #334155;
  --row-hover: #f8faff;
}

*, *::before, *::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.45;
}

#siteHeader {
  min-height: 57px;
}

main {
  max-width: 960px;
  margin: 0 auto;
  padding: 20px 16px 60px;
}

section.panel {
  background: var(--card);
  border: 1px solid #e2e8f0;
  border-radius: 16px;
  padding: 22px;
  box-shadow: 0 6px 24px rgba(15, 23, 42, 0.04);
}

.panel-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.panel-heading {
  flex: 1 1 360px;
}

h1 {
  margin: 0 0 6px;
  font-size: 1.2rem;
  font-weight: 800;
}

.desc {
  margin: 0;
  color: var(--muted);
  font-size: 0.88rem;
}

.refresh-controls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.refresh-btn {
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #0f172a;
  padding: 8px 13px;
  border-radius: 9px;
  font-size: 0.84rem;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.refresh-btn:hover:not(:disabled) {
  background: #f8fafc;
  border-color: #94a3b8;
}

.refresh-btn:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.refresh-status {
  font-size: 0.8rem;
  color: var(--muted);
  white-space: nowrap;
}

.table-wrap {
  border: 1.5px solid var(--border);
  border-radius: 12px;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  background: #fff;
}

table.flight-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
}

table.flight-table th,
table.flight-table td {
  border: 1px solid var(--border);
  padding: 10px 12px;
  text-align: center;
  vertical-align: middle;
}

table.flight-table thead th {
  background: #f1f5f9;
  font-weight: 800;
  color: #1e293b;
  font-size: 0.86rem;
}

table.flight-table tbody tr:hover {
  background: var(--row-hover);
}

table.flight-table tbody tr.group-start td {
  border-top: 3px solid var(--group-divider);
}

.col-flight { width: 22%; }
.col-half { width: 29%; }
.col-status { width: 20%; }

.flight-code {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 8px;
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 800;
  font-size: 0.9rem;
  white-space: nowrap;
}

.takeoff-time-group {
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex-wrap: wrap;
  font-size: 0.8rem;
  font-weight: 700;
  color: #475569;
}

.time-scheduled-strike {
  text-decoration: line-through;
  color: #94a3b8;
  font-weight: 600;
}

.time-estimated {
  color: #0f172a;
  font-weight: 800;
}

.time-actual-takeoff {
  color: #047857;
  font-weight: 800;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  padding: 1px 6px;
  border-radius: 6px;
}

.airline-banner {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  font-weight: 700;
  color: #0f172a;
}

.airline-emblem {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
  border: 1px solid #cbd5e1;
  background: #ffffff;
}

.airline-emblem img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  transform: scale(1.28);
  display: block;
}

.place-main {
  font-weight: 700;
  color: #111827;
  font-size: 0.9rem;
}

.status-badge {
  display: inline-block;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 800;
  white-space: nowrap;
}

.status-before {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #cbd5e1;
}

.status-departed {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid #a7f3d0;
}

.status-delayed {
  background: #fef3c7;
  color: #92400e;
  border: 1px solid #fcd34d;
}

.empty-row {
  color: var(--muted);
  padding: 20px 12px;
  font-size: 0.88rem;
}

@media (max-width: 600px) {
  main {
    padding: 12px 8px 40px;
  }
  section.panel {
    padding: 14px 10px;
    border-radius: 12px;
  }
  h1 {
    font-size: 1.05rem;
  }
  .desc {
    font-size: 0.8rem;
  }
  .refresh-btn {
    padding: 7px 11px;
    font-size: 0.78rem;
  }
  .refresh-status {
    font-size: 0.74rem;
  }
  table.flight-table {
    font-size: 0.78rem;
  }
  table.flight-table th,
  table.flight-table td {
    padding: 7px 5px;
  }
  .col-flight { width: 25%; }
  .col-half { width: 27%; }
  .col-status { width: 21%; }
  .flight-code {
    padding: 3px 7px;
    font-size: 0.78rem;
  }
  .takeoff-time-group {
    font-size: 0.72rem;
  }
  .airline-banner {
    gap: 6px;
    font-size: 0.78rem;
  }
  .airline-emblem {
    width: 24px;
    height: 24px;
    border-radius: 6px;
  }
  .place-main {
    font-size: 0.76rem;
  }
  .status-badge {
    padding: 4px 7px;
    font-size: 0.72rem;
  }
}
