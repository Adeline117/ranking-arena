/**
 * #827: /following 并入统一"我的收藏"hub 的「关注」tab(FollowingPageClient
 * 在 hub 里复用,数据层零改动)。旧链接/书签重定向到该 tab。
 */

import { redirect } from 'next/navigation'

export default function FollowingPage() {
  redirect('/saved?tab=following')
}
