import path from 'node:path';

import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,

  // 0.7.2：关掉 Next dev 左下角那个黑底圆形「N」角标。
  // 用户以为是软件出错（还点了它，导致页面白屏/报错重启）。
  // Next 15 里 devIndicators 的 appIsrStatus / buildActivity 两个子项都已废弃，
  // 官方注释（node_modules/next/dist/server/config-shared.d.ts:895）写的是
  // 「To disable, set `devIndicators` to false」，所以直接给 false。
  // 这个总开关只影响 dev（prod 本来就不渲染指示器），生产包体积不变。
  devIndicators: false,

  // 0.6.0：老电脑启动慢主要是首包大——把图标库与 Radix 按需引入，
  // 只打进真正用到的模块，首屏 JS 明显变小。
  experimental: {
    optimizePackageImports: ['lucide-react', 'date-fns'],
  },

  // 0.9.4：从「内置 node 服务器 + 端口」改成真本地程序。
  // 原来 output:'standalone' 会打出一套 node server 进安装包（56MB node_modules），
  // 启动时还要 spawn 它、扫端口、等它起来。现在直接静态导出成一堆 html，
  // 由 Electron 的 protocol.handle('http') 在进程内应答 —— 不起服务器、不占端口，
  // 但 origin 仍然是 http://127.0.0.1:3939，用户已有的 IndexedDB 数据零迁移。
  output: 'export',

  // 不启用 trailingSlash：URL 保持 /projects/abc 这种原样，
  // 产物是 projects/abc.html（而不是 projects/abc/index.html），协议层只需按
  // 「有扩展名就直接读、没扩展名就试 .html/.txt」的规则找文件。
  trailingSlash: false,

  images: {
    unoptimized: true,
  },

  eslint: {
    ignoreDuringBuilds: true,
  },

  typedRoutes: false,

  webpack: (config) => {
    config.resolve = config.resolve ?? {};
    config.resolve.fallback = {
      ...(config.resolve.fallback ?? {}),
      fs: false,
      path: false,
      os: false,
      https: false,
      http: false,
      crypto: false,
      stream: false,
      buffer: false,
      url: false,
      zlib: false,
    };

    // pptxgenjs 主入口引用了 node:fs / node:https（Node 分支）。
    // 浏览器构建直接指向它自带的 UMD 浏览器包，避免 node: 协议报错。
    config.resolve.alias = {
      ...(config.resolve.alias ?? {}),
      // 只在排查水合失败（React #418）时打开：DEBUG_HYDRATION=1 会把 react/react-dom
      // 换成 development 版，这样生产包里也能看到「服务器渲染了什么、客户端渲染了什么」的完整差异。
      // 平时绝对不要开：dev 版体积大、速度慢，只用来定位。
      ...(process.env.DEBUG_HYDRATION === '1'
        ? {
            react$: path.join(process.cwd(), 'node_modules', 'react', 'cjs', 'react.development.js'),
            'react/jsx-runtime$': path.join(
              process.cwd(),
              'node_modules',
              'react',
              'cjs',
              'react-jsx-runtime.development.js',
            ),
            'react/jsx-dev-runtime$': path.join(
              process.cwd(),
              'node_modules',
              'react',
              'cjs',
              'react-jsx-dev-runtime.development.js',
            ),
            'react-dom$': path.join(
              process.cwd(),
              'node_modules',
              'react-dom',
              'cjs',
              'react-dom.development.js',
            ),
            'react-dom/client$': path.join(
              process.cwd(),
              'node_modules',
              'react-dom',
              'cjs',
              'react-dom-client.development.js',
            ),
          }
        : {}),
      pptxgenjs$: path.join(
        process.cwd(),
        'node_modules',
        'pptxgenjs',
        'dist',
        'pptxgen.bundle.js',
      ),
    };

    return config;
  },
};

export default nextConfig;
