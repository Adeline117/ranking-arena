#!/bin/bash
# 阶段 3 第 6 项：12-16 集中失败的本机证据（只读，只在跑抓取 worker 的那台 Mac 上有效）。
# 取三样：登录会话记录、PM2 守护进程启动时间、抓取 worker 错误日志里 Chromium 启动失败的条数和首末时间。
# 日志时间是本机时间（PST，UTC-8）。用法：bash scripts/audit/74-1216-logs.sh > scripts/audit/out/74-1216-logs.txt
export LC_ALL=C
LOGDIR="${AUDIT_INGEST_LOG_DIR:-$HOME/ranking-arena/worker/logs}"
echo "## last -6（登录会话）"; last -6 | head -8
echo; echo "## PM2 守护进程启动时间"; ps -o lstart= -p "$(pgrep -f 'PM2.*God' | head -1)" 2>/dev/null
echo; echo "## 抓取 worker 错误日志里 mach_port_rendezvous 的条数与首末时间"
for f in "$LOGDIR"/ingest-error__2026-12-1[5-7]*.log "$LOGDIR"/ingest-error.log; do
  [ -f "$f" ] || continue
  n=$(grep -c "mach_port_rendezvous" "$f")
  first=$(grep -m1 "mach_port_rendezvous" "$f" | cut -c1-19)
  last=$(grep "mach_port_rendezvous" "$f" | tail -1 | cut -c1-19)
  echo "$(basename "$f")  条数=$n  首=$first  末=$last"
done
echo; echo "## 原文一条"
grep -h -m1 "mach_port_rendezvous" "$LOGDIR"/ingest-error__2026-12-16_10-26-05.log | cut -c1-260
echo; echo "## 10:10:42（UTC 18:10:42）前后的一次启动失败"
grep -h -m1 -A3 "10:10:42: \[tier-" "$LOGDIR"/ingest-error__2026-12-16_10-26-05.log | cut -c1-260
echo; echo "## 非浏览器类失败（fetch failed / ENOTFOUND / getaddrinfo）在同一日志里的条数"
for f in "$LOGDIR"/ingest-error__2026-12-16_1*.log; do echo "$(basename "$f") fetch_failed=$(grep -c 'fetch failed' "$f") dns=$(grep -c -E 'ENOTFOUND|getaddrinfo|EAI_AGAIN' "$f")"; done
