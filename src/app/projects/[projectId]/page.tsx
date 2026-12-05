// src/app/projects/[projectId]/page.tsx
// 0.9.4：拆成「服务端薄壳 + 客户端组件」。
//
// 静态导出（output: 'export'）下，带参数的动态路由必须在构建时就知道要生成哪些页面，
// 否则 next build 直接报「Page is missing param ... generateStaticParams()」。
// 用户的项目 id 是运行时才有的，所以这里只预渲染一个模板页 __id__，
// 真实 id 由 Electron 的协议层在请求时回退到这个模板（见 electron/web-server.cjs）。
//
// 工作台本体在 workbench-client.tsx —— 它从 usePathname() 里取真实 id，
// 而不是 useParams()（回退模板下 useParams 拿到的是 __id__）。
import WorkbenchClient from './workbench-client';

export function generateStaticParams() {
  // 只生成一个哨兵页；路径里出现这个 id 的概率可以忽略，就算真撞上也不影响使用。
  return [{ projectId: '__id__' }];
}

export default function Page() {
  return <WorkbenchClient />;
}
