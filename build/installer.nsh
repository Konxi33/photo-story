; build/installer.nsh
; 安装器只做三件事——
;   1) 覆盖安装时清掉旧版中文 exe（0.3.5 及更早），避免两个主程序并存
;   2) 装完后通知资源管理器重建图标缓存（1.0.0.1 起）
;   3) 卸载后顺手删掉空目录
;
; 为什么 1.0.0 的桌面图标没换（1.0.0.1 修）：
; exe 里的图标其实已经是新的（ExtractAssociatedIcon 抽出来就是新图），
; 桌面快捷方式也重建了，但 Windows 的 IconCache.db 仍拿旧图 —— 用户看到
; 的还是上一版的绿书本。光删快捷方式没用，必须让外壳知道「图标变了」。
; SHChangeNotify(SHCNE_ASSOCCHANGED) 就是外壳的「重建缓存」信号。
;
; 运行中检测由 electron-builder 自带的 CHECK_APP_RUNNING 处理（会提示关闭软件）；
; 卸载快捷方式由应用启动时补建（见 main.cjs 的 ensureUninstallShortcut）。

!macro customInstall
  Delete "$INSTDIR\照片故事.exe"

  ; 只删本应用自己的图标缓存条目不够可靠（缓存按 exe 路径 + 时间戳索引），
  ; 直接让外壳整表重建：SHCNE_ASSOCCHANGED = 0x08000000，SHCNF_IDLIST = 0。
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  ; 卸载同样要刷新，否则「已卸载」的图标会以幽灵形式留在桌面缓存的记忆里。
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  RMDir "$INSTDIR"
!macroend
