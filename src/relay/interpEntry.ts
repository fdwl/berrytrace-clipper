/** 由后台按需注入页面主世界（scripting.executeScript 的 files），只挂一个全局入口。见 interpRun.ts。 */
import { INTERP_GLOBAL } from './interpName';
import { runInterpreted } from './interpRun';

(window as unknown as Record<string, unknown>)[INTERP_GLOBAL] = runInterpreted;
