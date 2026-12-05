// src/app/page.tsx
'use client';

import { useEffect } from 'react';

import { ROUTES } from '@/config/app';

// 0.5.5：打开软件默认落在「照片故事」主页，而不是项目列表。
// 主页是整本软件的封面：一句招呼、最近的册子、入口三连。
//
// 0.9.4：0.9.4 起是静态导出（真本地程序），服务端 redirect() 不再可用 ——
// 它在 export 模式下会让构建报「redirect() 不能用于静态页面」。
// 改由客户端跳转；首帧由 layout 里的 APPEARANCE_SCRIPT 盖住（它会按
// ps:start-page 直接把用户送到主页或上次的项目，同时挡住这一帧白屏）。
export default function RootPage() {
  useEffect(() => {
    // replace 而不是 push：用户的返回键不应该回到这个空页面。
    window.location.replace(ROUTES.home);
  }, []);

  return (
    <main className="grid min-h-screen place-items-center">
      <p className="text-[13px] text-[var(--muted)]">正在打开…</p>
    </main>
  );
}
