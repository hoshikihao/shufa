import { getWorkContext, setWorkAccount, claimGuestWorks } from './works.js';
let currentUser = null, refreshing = null;
export const getUser = () => currentUser;
export const getAccount = getWorkContext;
export async function authRequest(path, body) {
  const response = await fetch('/api/auth/' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  let data; try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) { const error = new Error(data.error || data.message || '账户服务暂时无法连接'); error.status = response.status; error.code = data.code; throw error; }
  return data;
}
export function refreshAccount() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    let state = await getWorkContext();
    try {
      if (state.pendingLogout) {
        await authRequest('sign-out', {});
        state = await setWorkAccount(null);
      }
      const session = await authRequest('get-session');
      const latest = await getWorkContext();
      // 请求期间主动退出或切换后，不接收旧会话结果。
      if (latest.generation !== state.generation) return latest;
      currentUser = session?.user?.emailVerified ? session.user : null;
      if (currentUser) {
        if (state.userId !== currentUser.id || state.status !== 'authenticated') state = await setWorkAccount(currentUser.id);
        await claimGuestWorks(currentUser.id);
      } else if (state.userId || state.status !== 'guest') state = await setWorkAccount(null);
      return state;
    } catch (error) {
      const latest = await getWorkContext();
      if (latest.generation !== state.generation) return latest;
      if (state.userId && !state.pendingLogout && state.status !== 'locked' && (!error.status || error.status >= 500)) {
        if (state.status !== 'offline') state = await setWorkAccount(state.userId, 'offline');
      }
      return state;
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}
export async function signOut() {
  currentUser = null;
  // 先本机锁定，再发退出；无网络时仍不能继续显示账户缓存或重用 cookie 自动登录。
  await setWorkAccount(null, 'locked', true);
  try { await authRequest('sign-out', {}); await setWorkAccount(null); }
  catch { /* pendingLogout 持久保存；联网后先完成服务器退出。 */ }
}
export async function socialLogin(link = false) {
  const result = await authRequest(link ? 'link-social' : 'sign-in/social', { provider: 'google', callbackURL: location.origin + '/works.html' });
  if (!result.url) throw new Error('Google 登录暂不可用');
  location.assign(result.url);
}
