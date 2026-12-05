// src/lib/api/http.ts
// 0.9.4：API 业务逻辑与「跑在哪个宿主里」解耦。
//
// 以前每个 /api/* 都直接拿 Next 的 NextResponse（来自 Next 的服务端运行时），
// 于是这份逻辑只能活在这个宿主里：跑 Next 服务进程。
// 现在电脑端要变成真正的本地应用（不起 HTTP 服务、不占端口），
// 同一份逻辑必须能被 Electron 主进程直接调用；以后转到手机上，
// 也只需要换一个 adapter（Capacitor / 原生桥），业务代码一行不用改。
//
// 所以这里只定义两样东西：一个最小的响应结构 + 一个 json() 构造器。
// 路由文件里写成 `json(body, { status, headers })`，谁来跑都行。

/** 一个不依赖任何框架的 JSON 响应 */
export interface ApiResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** 构造 JSON 响应（对应 NextResponse.json 的最小子集） */
export function json(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> },
): ApiResult {
  return {
    status: init?.status ?? 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(init?.headers ?? {}),
    },
    body: JSON.stringify(body),
  };
}
