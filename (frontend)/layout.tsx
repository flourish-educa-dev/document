'use client';

import { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ContextGlobal } from '@/externals/components/ContextGlobal';
import { api } from '@/externals/utils/fe';
import { canAccessSubApp, checkAccess, onLogout } from '@/internals/utils/auth';
import { ToastContainer } from 'react-toastify';
import Loading from '@/externals/components/Loading';
import 'react-toastify/dist/ReactToastify.css';

export const dummyUser: typeUserAuthed = {
  id: 1,
  username: 'admin_document',
  name: 'Administrator Dokumen',
  user_type: 'Admin',
  roles: {
    document: {
      user_role_id: 1,
      user_id: 1,
      role_id: 1,
      name: 'Super Admin',
      permissions: {
        'crud@all': ['read', 'write', 'delete'],
      },
    },
  },
};

export const ContextApp = createContext({} as {
  ca: (rules?: Record<string, string[]>) => string;
});

export function useContextApp() {
  return useContext(ContextApp);
}

export default function DocumentLayout({ children }: { children: ReactNode }) {
  const pathName = usePathname();
  const [UserAuthed, setUserAuthed] = useState<typeUserAuthed>({});
  const [StatusCode, setStatusCode] = useState(200);

  useEffect(() => {
    const isIframe = typeof window !== 'undefined' && window.parent && window.parent !== window;

    api({ url: `/api/profile` })
      .then(async (res) => {
        if (res.status === 200) {
          const { user } = await res.json();
          user.statusCode = 200;
          setUserAuthed(user);
          if (!isIframe) sessionStorage.setItem('userAuthed', JSON.stringify(user));
        } else {
          if (res.status === 401 && !isIframe) onLogout();
          setUserAuthed({ statusCode: res.status });
          setStatusCode(res.status);
        }
      })
      .catch(() => {
        if (!isIframe) onLogout();
        setUserAuthed({ statusCode: 401 });
        setStatusCode(401);
      });
  }, [pathName]);

  useEffect(() => {
    if ([200, 202, 422].includes(StatusCode)) setStatusCode(200);
  }, [pathName]);

  if (typeof window !== 'undefined') {
    window.__app = { ...(window.__app ?? {}), appCode: 'document' };
  }

  const isAppAllowed = canAccessSubApp('document', UserAuthed);
  const ca = (rules?: Record<string, string[]>) =>
    isAppAllowed ? checkAccess(rules ?? {}, UserAuthed?.roles?.['document']) || 'allowed' : '';
  let statusCode = StatusCode;
  if ([200, 202, 422].includes(StatusCode) && !isAppAllowed) statusCode = 403;

  if (UserAuthed?.statusCode !== 200) {
    return (
      <div className="h-screen">
        <Loading statusCode={UserAuthed?.statusCode} />
      </div>
    );
  }

  return (
    <ContextGlobal.Provider value={{ UserAuthed, setUserAuthed, StatusCode, setStatusCode }}>
      <ContextApp.Provider value={{ ca }}>
        <main className="h-screen w-screen overflow-hidden bg-slate-100 flex flex-col antialiased text-slate-800">
          {[200, 202, 422].includes(statusCode) ? (
            children
          ) : (
            <Loading statusCode={statusCode} className="h-screen" />
          )}
        </main>
        <ToastContainer position="bottom-right" autoClose={3000} theme="colored" />
      </ContextApp.Provider>
    </ContextGlobal.Provider>
  );
}
