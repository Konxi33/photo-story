// src/app/layout.tsx
import type { Metadata } from 'next';
import { Toaster } from '@/components/ui/sonner';
import { APP_DESCRIPTION, APP_NAME, APP_NAME_EN } from '@/config/app';
import { DEFAULT_MOTION } from '@/lib/motion-prefs';
import { DEFAULT_UI_PREFS } from '@/lib/ui-prefs';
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
 * 首帧脚本：把用户存过的外观 / 侧栏 / 动效 / 界面偏好画到 <html> 上。
 *
 * 0.9.4：软件改成了静态导出（真本地程序），服务端不再有 cookies() 可以读 ——
 * 所以这段脚本从「兜底」变成了**唯一**的首帧来源，必须自己把 4 组偏好全读出来：
 *   ps:appearance      主题、深浅、玻璃、字体  → data-theme / data-theme-mode / data-glass / data-font
 *   ps:sidebar-collapsed                       → data-sidebar
 *   ps:motion          动效档位 + 7 个区域     → data-motion / data-motion-* / --motion-scale
 *   ps:ui-prefs        密度、圆角、侧栏宽等    → data-density / data-corner / …（0.9.4 新补）
 *
 * 全部遵循同一条规矩：**只有本地值和 HTML 上已有的值确实不一样才写**。
 * 0.7.3 之前无条件写属性，React 19 会在根元素上比对属性，一次打开抛一次 React #418、
 * 整棵树重画；0.8.0 又踩了一次 setProperty 重新序列化 style 导致 15 条路由全红。
 * 静态导出的首帧 HTML 里画的是默认值，所以这段脚本会真的动手 —— 但路径不变，
 * 写法的约束也就没变。
 *
 * 写 CSS 变量的顺序也重要：--glass-blur / --motion-scale 用 getPropertyValue 先读，
 * 相同就不写，避免 CSSOM 把 style 重新序列化成不同字符串。
 */
const APPEARANCE_SCRIPT = `(function(){try{
var d=document.documentElement;
function set(k,v){if(d.dataset[k]!==v){d.dataset[k]=v;}}
function num(v){var n=parseFloat(v);return isFinite(n)?n:null;}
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
  // 1.0.0.1：背景主题（纸白 / 暖黄 / 冷灰 / 暗色）。以前只进 kv 没人读，
  // 首帧也不画，切页面会闪一下旧纸色，所以这里必须跟主题同一处落定。
  var bg=s.background;
  set('bg',bg==='warm'||bg==='cool'||bg==='dark'?bg:'paper');
  if(num(s.glassBlur)>0){var gb=String(num(s.glassBlur))+'px';if(d.style.getPropertyValue('--glass-blur')!==gb){d.style.setProperty('--glass-blur',gb);}}
}
try{var c=localStorage.getItem('ps:sidebar-collapsed');if(c!==null){set('sidebar',c==='1'?'compact':'expanded');}}catch(e){}
try{
  var m=localStorage.getItem('ps:motion');
  if(m){
    var mo=JSON.parse(m)||{};var lv=mo.level||'full';var rg=mo.regions||{};
    set('motion',lv);
    var names=['page','cards','wall','sidebar','dialogs','numbers','background'];
    for(var i=0;i<names.length;i++){
      var n=names[i];var on=rg[n]!==false&&lv!=='off';
      set('motion'+n.charAt(0).toUpperCase()+n.slice(1),on?'on':'off');
    }
    var sc = lv==='off'?0:(lv==='minimal'?0.45:(lv==='normal'?0.8:1));
    if(d.style.getPropertyValue('--motion-scale')!==String(sc)){d.style.setProperty('--motion-scale',String(sc));}
  }
}catch(e){}
// 0.9.4：界面偏好（0.9.2 加的 8 项）。以前靠服务端读 cookie 直出，现在只能在这里读。
try{
  var uraw=localStorage.getItem('ps:ui-prefs');
  if(uraw){
    var u=JSON.parse(uraw)||{};
    var DEN=['relaxed','normal','compact'],COR=['soft','normal','sharp'],RW=['narrow','normal','wide'],RS=['auto','always'],PC=['edit','select'];
    function pick(a,v,f){return a.indexOf(v)>=0?v:f;}
    set('density',pick(DEN,u.uiDensity,'normal'));
    set('corner',pick(COR,u.cornerStyle,'normal'));
    set('railWidth',pick(RW,u.railWidth,'normal'));
    set('railScrollbar',pick(RS,u.railScrollbar,'auto'));
    set('hoverLift',u.hoverLift===false?'off':'on');
    set('autoHideHeader',u.autoHideHeader===true?'on':'off');
    set('wallHoverZoom',u.wallHoverZoom===false?'off':'on');
    set('photoClick',pick(PC,u.photoClickAction,'edit'));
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

// 0.9.4：静态导出后没有服务端 cookie 可读，HTML 里画的是**默认偏好**，
// 再由上面那段首帧脚本按 localStorage 覆盖成用户真正的设置。
// 这里直接取默认常量，而不是各写一遍字面量 —— 默认值改了只有一处要动。
const DEFAULT_THEME = 'light';
const DEFAULT_MOTION_ATTRS: Record<string, string> = {
  'data-motion-page': 'on',
  'data-motion-cards': 'on',
  'data-motion-wall': 'on',
  'data-motion-sidebar': 'on',
  'data-motion-dialogs': 'on',
  'data-motion-numbers': 'on',
  'data-motion-background': 'on',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      data-theme={DEFAULT_THEME}
      data-theme-mode="system"
      data-glass="off"
      data-font="round"
      data-bg="paper"
      data-sidebar="expanded"
      data-motion={DEFAULT_MOTION.level}
      {...DEFAULT_MOTION_ATTRS}
      data-density={DEFAULT_UI_PREFS.uiDensity}
      data-corner={DEFAULT_UI_PREFS.cornerStyle}
      data-rail-width={DEFAULT_UI_PREFS.railWidth}
      data-rail-scrollbar={DEFAULT_UI_PREFS.railScrollbar}
      data-hover-lift={DEFAULT_UI_PREFS.hoverLift ? 'on' : 'off'}
      data-auto-hide-header={DEFAULT_UI_PREFS.autoHideHeader ? 'on' : 'off'}
      data-wall-hover-zoom={DEFAULT_UI_PREFS.wallHoverZoom ? 'on' : 'off'}
      data-photo-click={DEFAULT_UI_PREFS.photoClickAction}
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

