// src/app/layout.tsx
import type { Metadata } from 'next';
import type { CSSProperties } from 'react';
import { cookies } from 'next/headers';
import { Toaster } from '@/components/ui/sonner';
import { APP_DESCRIPTION, APP_NAME, APP_NAME_EN } from '@/config/app';
import { UI_COOKIE, SIDEBAR_COOKIE } from '@/lib/appearance';
import { MOTION_COOKIE, MOTION_REGIONS, readMotionCookie, resolveMotion } from '@/lib/motion-prefs';
import { UI_PREFS_COOKIE, readUiPrefsCookie } from '@/lib/ui-prefs';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: `${APP_NAME} · ${APP_DESCRIPTION}`,
    template: `%s · ${APP_NAME}`,
  },
  description: APP_DESCRIPTION,
  applicationName: APP_NAME,
  authors: [{ name: APP_NAME_EN }],
  icons: { icon: '/favicon.svg' },
};

/**
 * 首帧脚本：只在「本地值和服务器渲染出来的值确实不一样」时才动手。
 *
 * 0.7.3 之前它无条件写 <html> 的 data-* ，React 19 会在根元素上比对属性，
 * 于是一次打开就抛一次水合失败（React #418，args=HTML）、整棵树重画。
 * 现在服务端会按 cookie（`ps_ui` / `ps_side`）把同样一份值渲染进 HTML，
 * 正常情况下脚本一个属性都不碰；只有 cookie 过期、或用户刚好在别处改过设置时才补一次。
 */
const APPEARANCE_SCRIPT = `(function(){try{
var d=document.documentElement;
function set(k,v){if(d.dataset[k]!==v){d.dataset[k]=v;}}
var raw=localStorage.getItem('ps:appearance');
if(raw){
  var s=JSON.parse(raw)||{};
  var dark;
  if(s.themeMode==='dark'){dark=true;}
  else if(s.themeMode==='light'){dark=false;}
  else if(s.themeMode==='system'){dark=window.matchMedia('(prefers-color-scheme: dark)').matches;}
  else {dark=!!s.darkMode;}
  set('theme',dark?'dark':'light');
  set('themeMode',s.themeMode||'system');
  set('glass',s.glass?'on':'off');
  set('font',s.fontFamily||'round');
}
try{var c=localStorage.getItem('ps:sidebar-collapsed');if(c!==null){set('sidebar',c==='1'?'compact':'expanded');}}catch(e){}
try{
  var m=localStorage.getItem('ps:motion');
  if(m){
    var mo=JSON.parse(m)||{};var lv=mo.level||'full';var rg=mo.regions||{};
    if(lv==='off'){lv='off';}
    set('motion',lv);
    var names=['page','cards','wall','sidebar','dialogs','numbers','background'];
    for(var i=0;i<names.length;i++){
      var n=names[i];var on=rg[n]!==false&&lv!=='off';
      set('motion'+n.charAt(0).toUpperCase()+n.slice(1),on?'on':'off');
    }
    // 0.8.0：JS 动效（数字滚动、侧栏指示条）按这个倍数算时长。
    // 不写的话首帧读到的 --motion-scale 是空串，Number('') 是 0，动画会直接跳到终点。
    // 注意：setProperty 会走 CSSOM 重新序列化整个 style 属性（"a:1" 会变成 "a: 1;"），
    // 哪怕写进去的值一模一样，<html> 的 style 字符串也变了 —— 根元素上就是一次水合失败。
    // 所以先读、真的不同才写。（0.8.0 实测：这一行让 15 条路由全部抛 #418。）
    var sc = lv==='off'?0:(lv==='minimal'?0.45:(lv==='normal'?0.8:1));
    if(d.style.getPropertyValue('--motion-scale')!==String(sc)){d.style.setProperty('--motion-scale',String(sc));}
  }
}catch(e){}
// 0.8.8：启动页（设置里的「打开就进项目列表」/「回到上次的位置」）。
// AppShell 是在挂载之后才知道 startPage 的，那时 /home 已经画出来 100–500ms 了 ——
// 用户看到的是「先闪一下首页，再跳到项目列表」。整页里唯一能在**首帧之前**说话的地方
// 就是这段内联脚本：命中启动页就先铺一层不透明的纸色遮罩，AppShell 挂载后按 id
// 认领这层遮罩（ensureVeil 会复用已存在的节点），等目标路由画好再一次性揭开。
// 挂在 <html> 上而不是 <body>：body 的孩子由 React 水合比对，多塞一个节点会直接水合失败。
// 注意「/」是服务端 307 到 /home 的，脚本跑到这里时 pathname 已经是 /home ——
// 所以 /home 也要算。AppShell 在 /home 上同样会按 startPage 跳走，两边条件一致。
var p0=location.pathname;
if(p0==='/'||p0==='/index.html'||p0==='/home'||p0==='/home/'){
  try{
    var spn=localStorage.getItem('ps:start-page');
    if(spn==='projects'||spn==='keep'){
      // 'keep' 没有可用上一条路由时，AppShell 会留在首页 —— 那就一帧都别遮，
      // 否则遮罩会一直等到 4 秒兜底才退，反而更糟。
      var wanted=true;
      if(spn!=='projects'){
        var last=localStorage.getItem('ps:last-route');
        wanted=!!last&&last!=='/'&&last!=='/home';
      }
      if(wanted){
        var boot=document.createElement('div');
        boot.id='ps-page-veil';
        boot.setAttribute('aria-hidden','true');
        boot.setAttribute('data-boot','1');
        // 颜色跟首帧已经是深色还是浅色走：服务端按 cookie 把 data-theme 画在 <html> 上了，
        // 所以这里读属性比读 localStorage 更准（用户没存过 ps:appearance 时 dark 是 undefined）。
        var isDark=d.dataset.theme==='dark'||dark===true;
        boot.style.cssText='position:fixed;inset:0;z-index:80;pointer-events:none;opacity:1;'
          +'background:'+(isDark?'#0b0b0f':'#f5f3ee')+';';
        d.appendChild(boot);
        // 兜底：万一应用没挂起来、或导航被取消，4 秒后自己退场，不能留一块白屏。
        setTimeout(function(){
          if(!boot.parentNode)return;
          boot.style.transition='opacity 180ms ease-out';
          boot.style.opacity='0';
          setTimeout(function(){if(boot.parentNode)boot.parentNode.removeChild(boot);},240);
        },4000);
      }
    }
  }catch(e){}
}
}catch(e){}})();`;

type UiState = {
  theme: 'dark' | 'light';
  themeMode: string;
  glass: 'on' | 'off';
  font: string;
  blur: number;
};

function readUi(cookieValue: string | undefined): UiState {
  const [theme, themeMode, glass, font, blur] = (cookieValue ?? '').split('|');
  return {
    theme: theme === 'dark' ? 'dark' : 'light',
    themeMode: themeMode || 'system',
    glass: glass === 'on' ? 'on' : 'off',
    font: font || 'round',
    blur: Number(blur) > 0 ? Number(blur) : 24,
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const jar = await cookies();
  const ui = readUi(jar.get(UI_COOKIE)?.value);
  const sidebar = jar.get(SIDEBAR_COOKIE)?.value === 'compact' ? 'compact' : 'expanded';
  // 0.8.0：动效偏好也走 cookie，服务端直接画成 data-motion-* —— 首帧就不会「先动一下再停」
  const motion = resolveMotion(readMotionCookie(jar.get(MOTION_COOKIE)?.value), false);
  const motionAttrs = MOTION_REGIONS.reduce<Record<string, string>>((acc, region) => {
    const key = `data-motion-${region}`;
    acc[key] = motion.regions[region] && motion.level !== 'off' ? 'on' : 'off';
    return acc;
  }, {});

  // 0.9.2：界面偏好（密度/圆角/侧栏宽度/滚动条/悬停抬升）同样走 cookie 服务端直出，
  // 否则用户改了「紧凑」之后每次冷启动都会先按标准密度画一帧再跳——那一下就是半成品味的来源。
  const prefs = readUiPrefsCookie(jar.get(UI_PREFS_COOKIE)?.value);

  // 首帧就把主题、玻璃、字体、侧栏密度画进 HTML，React 水合时两边一致。
  const htmlStyle = {
    '--glass-blur': `${ui.blur}px`,
    '--motion-scale': String(motion.scale),
    colorScheme: ui.theme,
  } as CSSProperties;

  return (
    <html
      lang="zh-CN"
      data-theme={ui.theme}
      data-theme-mode={ui.themeMode}
      data-glass={ui.glass}
      data-font={ui.font}
      data-sidebar={sidebar}
      data-motion={motion.level}
      {...motionAttrs}
      data-density={prefs.uiDensity}
      data-corner={prefs.cornerStyle}
      data-rail-width={prefs.railWidth}
      data-rail-scrollbar={prefs.railScrollbar}
      data-hover-lift={prefs.hoverLift ? 'on' : 'off'}
      data-auto-hide-header={prefs.autoHideHeader ? 'on' : 'off'}
      data-wall-hover-zoom={prefs.wallHoverZoom ? 'on' : 'off'}
      data-photo-click={prefs.photoClickAction}
      style={htmlStyle}
      suppressHydrationWarning
    >
      <body className="min-h-dvh bg-paper text-ink antialiased">
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_SCRIPT }} />
        {children}
        <Toaster position="top-center" closeButton richColors={false} />
      </body>
    </html>
  );
}
