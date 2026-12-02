/** 三个例子对外暴露的统一动作协议（同步工具条与脚本都派发这些动作） */

export interface ActionSource {
  source?: string;
}

export type ViewsAction =
  | ({ type: 'select'; index: number } & ActionSource)
  | ({ type: 'next' } & ActionSource)
  | ({ type: 'prev' } & ActionSource)
  | ({ type: 'replay' } & ActionSource)
  | { type: 'reset' };

export type ExpandAction =
  | ({ type: 'toggle'; id: string } & ActionSource)
  | ({ type: 'set'; id: string; open: boolean } & ActionSource)
  | ({ type: 'expandAll' } & ActionSource)
  | ({ type: 'collapseAll' } & ActionSource)
  | { type: 'reset' };

export type ToastAction =
  | ({ type: 'show'; preset?: number } & ActionSource)
  | ({ type: 'burst'; count?: number } & ActionSource)
  | { type: 'close'; id?: number }
  | { type: 'reset' };

export type ProbeAction = { type: 'play' } | { type: 'reset' };

export type ExampleAction = ViewsAction | ExpandAction | ToastAction;
