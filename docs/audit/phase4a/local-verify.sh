#!/bin/bash
# 阶段 4A 本地验证：对本机开发服务（开关默认关闭）逐个请求，记录状态码。
B="${BASE:-http://localhost:3411}"
code() { curl -s -m 240 -o /tmp/p4a_body -w "%{http_code}" -A "Mozilla/5.0" "$@"; }
row() { printf "%-78s %s\n" "$1" "$2"; }
echo "## 页面（GET）"
for u in / /hot /groups /groups/apply /post/00000000-0000-0000-0000-000000000000 /hashtag/btc /channels /favorites /messages /my-posts /claim /trader/authorize /settings/linked-accounts /inbox /pricing /methodology /market /search?q=btc /rankings/exchanges; do row "$u" "$(code "$B$u")"; done
echo; echo "## 接口"
row "GET  /api/posts?limit=3" "$(code "$B/api/posts?limit=3")"
row "GET  /api/groups" "$(code "$B/api/groups")"
row "GET  /api/channels" "$(code "$B/api/channels")"
row "GET  /api/hashtags/trending" "$(code "$B/api/hashtags/trending")"
row "GET  /api/conversations" "$(code "$B/api/conversations")"
row "GET  /api/bookmark-folders" "$(code "$B/api/bookmark-folders")"
row "GET  /api/messages/unread-count" "$(code "$B/api/messages/unread-count")"
row "GET  /api/notifications（未登录，预期 401 而不是 404）" "$(code "$B/api/notifications")"
row "GET  /api/traders/claim/status?trader_id=x&source=gmx" "$(code "$B/api/traders/claim/status?trader_id=x&source=gmx")"
row "POST /api/traders/claim" "$(code -X POST -H 'content-type: application/json' -d '{}' "$B/api/traders/claim")"
row "POST /api/traders/claim/wallet-challenge" "$(code -X POST -H 'content-type: application/json' -d '{}' "$B/api/traders/claim/wallet-challenge")"
row "GET  /api/admin/claims" "$(code "$B/api/admin/claims")"
row "POST /api/stripe/create-checkout" "$(code -X POST -H 'content-type: application/json' -d '{"plan":"monthly"}' "$B/api/stripe/create-checkout")"
row "POST /api/stripe/create-api-checkout" "$(code -X POST -H 'content-type: application/json' -d '{}' "$B/api/stripe/create-api-checkout")"
row "POST /api/tip/checkout" "$(code -X POST -H 'content-type: application/json' -d '{}' "$B/api/tip/checkout")"
row "POST /api/stripe/portal（未登录，预期 401 而不是 404）" "$(code -X POST -H 'content-type: application/json' -d '{}' "$B/api/stripe/portal")"
row "GET  /api/subscription（未登录，预期 401 而不是 404）" "$(code "$B/api/subscription")"
row "GET  /api/traders?timeRange=90D&limit=3" "$(code "$B/api/traders?timeRange=90D&limit=3")"
row "GET  /api/search?q=btc" "$(code "$B/api/search?q=btc")"; python3 -c "
import json;d=json.load(open('/tmp/p4a_body'));x=d.get('data',d)
print('     search 返回的分组:', {k:(len(v) if isinstance(v,list) else v) for k,v in x.items() if isinstance(v,(list,int))} if isinstance(x,dict) else type(x))" 2>/dev/null
echo; echo "## 排名卡片"
row "审计假请求 /api/og/rank?name=Fake&rank=1&roi=99999&score=100" "$(code "$B/api/og/rank?name=Fake&rank=1&roi=99999&score=100") $(file -b /tmp/p4a_body | cut -c1-40)"
row "假请求带不存在的交易员 handle=Fake&platform=binance_futures&rank=1&roi=99999" "$(code -L "$B/api/og/rank?handle=Fake&platform=binance_futures&rank=1&roi=99999&score=100") $(file -b /tmp/p4a_body | cut -c1-40)"
row "真实交易员 + 伪造数字 handle=5204689871982847232&platform=binance_futures&window=90d&rank=1&roi=99999" "$(code -L "$B/api/og/rank?handle=5204689871982847232&platform=binance_futures&window=90d&rank=1&roi=99999&score=100") $(file -b /tmp/p4a_body | cut -c1-40)"; cp /tmp/p4a_body rank-real.png
row "非法窗口 window=1y" "$(code -L "$B/api/og/rank?handle=5204689871982847232&platform=binance_futures&window=1y")"
row "/share/rank/Fake?platform=binance_futures&rank=1&roi=99999" "$(code "$B/share/rank/Fake?platform=binance_futures&rank=1&roi=99999")"
row "/share/rank/5204689871982847232?platform=binance_futures&window=90d（预期跳转到详情页）" "$(code "$B/share/rank/5204689871982847232?platform=binance_futures&window=90d")"
echo; echo "## sitemap"
for id in 0 999; do curl -s -m 180 -A "Mozilla/5.0" "$B/api/sitemap-xml?shard=$id" -o sm-$id.xml -w "分片 $id 状态 %{http_code}\n"; printf "  /hot=%s /groups=%s /post/=%s /claim=%s /trader/=%s 总 url=%s\n" "$(grep -c '/hot<' sm-$id.xml)" "$(grep -c '/groups' sm-$id.xml)" "$(grep -c '/post/' sm-$id.xml)" "$(grep -c '/claim<' sm-$id.xml)" "$(grep -o '/trader/' sm-$id.xml | wc -l | tr -d ' ')" "$(grep -o '<loc>' sm-$id.xml | wc -l | tr -d ' ')"; done
