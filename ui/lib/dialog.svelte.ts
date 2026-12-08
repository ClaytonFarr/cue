/** App-wide confirm dialog and error toast, shown by Dialogs.svelte (in place of the browser's confirm and alert). */
type Ask = { title: string; body: string; action: string; danger: boolean; resolve: (ok: boolean) => void };

export const dialogs = $state<{ ask: Ask | null; toast: string | null }>({ ask: null, toast: null });

export function confirmAction(o: { title: string; body: string; action: string; danger?: boolean }): Promise<boolean> {
  dialogs.ask?.resolve(false);
  return new Promise((resolve) => {
    dialogs.ask = { danger: false, ...o, resolve };
  });
}

let timer: ReturnType<typeof setTimeout> | undefined;
export function showError(message: string) {
  dialogs.toast = message;
  clearTimeout(timer);
  timer = setTimeout(() => (dialogs.toast = null), 6000);
}
