import { useCallback, useEffect, useState } from 'react';
import { rbacApi, setOperatorSessionToken } from '../utils/api/enterprise';

export interface OperatorSessionInfo {
  operatorId: string;
  email: string;
  displayName: string;
  role: 'owner' | 'admin' | 'operator' | 'viewer';
  tenantIds: string[];
  activeTenantId: string;
  permissions: string[];
  expiresAt: string;
}

export interface OperatorRbacStatus {
  needsBootstrap: boolean;
  envPasscodeConfigured: boolean;
  enforced: boolean;
  operatorCount: number;
  tenantCount: number;
  activeSessionCount: number;
  session: OperatorSessionInfo | null;
}

export interface TenantWorkspace {
  id: string;
  name: string;
  slug?: string;
  allowedAgents?: string[];
}

export function hasOperatorPermission(
  session: OperatorSessionInfo | null | undefined,
  permission: string
): boolean {
  if (!session) return true;
  return Array.isArray(session.permissions) ? session.permissions.includes(permission) : false;
}

export function isReadOnlyViewerSession(
  session: OperatorSessionInfo | null | undefined
): boolean {
  return Boolean(session && session.role === 'viewer');
}

export function useOperatorSession() {
  const [status, setStatus] = useState<OperatorRbacStatus | null>(null);
  const [tenants, setTenants] = useState<TenantWorkspace[]>([
    { id: 'default', name: 'Default Organization' },
  ]);
  const [loading, setLoading] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    setLoading(true);
    try {
      const data = await rbacApi.status();
      setStatus(data);
      if (data?.session) {
        try {
          const opsData = await rbacApi.listOperators();
          if (Array.isArray(opsData?.tenants) && opsData.tenants.length > 0) {
            setTenants(opsData.tenants);
          }
        } catch {
          // Viewer/non-admin roles or transient errors keep default tenant list
        }
      }
      setAuthError(null);
    } catch (err: unknown) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to verify operator authentication status.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const bootstrapOwner = useCallback(
    async (payload: { email: string; displayName?: string; password: string }) => {
      setAuthBusy(true);
      setAuthError(null);
      try {
        const res = await rbacApi.bootstrap(payload);
        if (res?.token) {
          setOperatorSessionToken(res.token);
        }
        await refreshSession();
        return true;
      } catch (err: unknown) {
        setAuthError(
          err instanceof Error ? err.message : 'Failed to claim initial owner account.'
        );
        return false;
      } finally {
        setAuthBusy(false);
      }
    },
    [refreshSession]
  );

  const loginOperator = useCallback(
    async (payload: { email?: string; password: string }) => {
      setAuthBusy(true);
      setAuthError(null);
      try {
        const res = await rbacApi.login(payload);
        if (res?.token) {
          setOperatorSessionToken(res.token);
        }
        await refreshSession();
        return true;
      } catch (err: unknown) {
        setAuthError(err instanceof Error ? err.message : 'Invalid operator credentials.');
        return false;
      } finally {
        setAuthBusy(false);
      }
    },
    [refreshSession]
  );

  const logoutOperator = useCallback(async () => {
    try {
      await rbacApi.logout();
    } finally {
      setOperatorSessionToken('');
      await refreshSession();
    }
  }, [refreshSession]);

  const switchTenant = useCallback(
    async (tenantId: string) => {
      const res = await rbacApi.switchTenant(tenantId);
      setStatus((prev) =>
        prev && prev.session
          ? {
              ...prev,
              session: {
                ...prev.session,
                activeTenantId: res.activeTenantId || tenantId,
              },
            }
          : prev
      );
      return res;
    },
    []
  );

  return {
    rbacStatus: status,
    session: status?.session || null,
    tenants,
    loading,
    authBusy,
    authError,
    refreshSession,
    bootstrapOwner,
    loginOperator,
    logoutOperator,
    switchTenant,
    setAuthError,
  };
}
