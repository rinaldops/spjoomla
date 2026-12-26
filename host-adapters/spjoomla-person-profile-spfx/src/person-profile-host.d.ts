export interface PersonProfileAttachment { dispose(): void; abort(): void; open(): Promise<never>; }
export interface PersonProfileHostApi1 {
  readonly apiVersion: 1;
  readonly capabilities: { readonly attach: true; readonly open: false; readonly dispose: true; readonly abort: true; readonly expandedModal: false };
  attach(options: { element: HTMLElement; person: { upn: string; displayName: string }; signal?: AbortSignal; onCardOpen?: () => void; onCardClose?: () => void }): Promise<PersonProfileAttachment>;
  open(): Promise<never>;
  abort(): void;
  dispose(): void;
}
