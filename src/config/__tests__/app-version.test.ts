// src/config/__tests__/app-version.test.ts
// 0.8.7：版本号只有一处真源是 package.json，界面里的 APP_VERSION 必须跟它一致。
// 0.8.5 / 0.8.6 两次发布都忘了改 APP_VERSION，装好的应用一直显示 0.8.4，
// 更新检查也拿旧版本去比 —— 这个测试就是为了让这种漏改直接变红。
import { describe, expect, it } from 'vitest';

import packageJson from '../../../package.json';
import { APP_VERSION } from '@/config/app';

describe('应用版本号', () => {
  it('APP_VERSION 与 package.json 的 version 一致', () => {
    expect(APP_VERSION).toBe(packageJson.displayVersion ?? packageJson.version);
  });

  it('版本号是 x.y.z 形式', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+(?:\.\d+)?$/);
  });
});
