import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { getMyServerRoles } from "@/lib/admin-permissions.functions";

export type AppRole = "client" | "agent" | "super_agent" | "admin" | "super_admin";

export type Profile = {
  id: string;
  full_name: string;
  phone: string | null;
  country: string;
  language: string;
  kyc_status: "none" | "pending" | "approved" | "rejected";
};

export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      setLoading(false);
    });
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  return { session, user: session?.user ?? null, loading };
}

export function useProfile() {
  const { user, loading: sessionLoading } = useSession();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [roles, setRoles] = useState<AppRole[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async (uid: string) => {
    const [{ data: p }, { data: r }, serverRoles] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", uid).maybeSingle(),
      supabase.from("user_roles").select("role").eq("user_id", uid),
      getMyServerRoles().catch(() => null),
    ]);
    const fetchedRoles = Array.from(
      new Set([
        ...((r ?? []) as { role: AppRole }[]).map((x) => x.role),
        ...((serverRoles?.roles ?? []) as AppRole[]),
      ]),
    );
    const userEmail = user?.email?.toLowerCase().trim();
    const appMeta = (user?.app_metadata ?? {}) as Record<string, unknown>;
    const isAppMetaAdmin =
      appMeta["is_admin"] === true ||
      appMeta["role"] === "admin" ||
      appMeta["role"] === "super_admin";

    const isExplicitAdmin =
      userEmail === "charlesagency4@gmail.com" ||
      uid === "cca63804-b4c1-4221-bbd3-82258545f228" ||
      isAppMetaAdmin ||
      fetchedRoles.includes("admin") ||
      fetchedRoles.includes("super_admin");

    if (isExplicitAdmin && !fetchedRoles.includes("admin")) {
      fetchedRoles.push("admin");
    }

    const isAppMetaSuperAgent =
      Boolean(serverRoles?.isSuperAgent) ||
      appMeta["is_super_agent"] === true ||
      appMeta["role"] === "super_agent";

    if (isAppMetaSuperAgent && !fetchedRoles.includes("super_agent")) {
      fetchedRoles.push("super_agent");
    }
    const isUserAdmin = fetchedRoles.includes("admin") || isExplicitAdmin;

    const effectiveProfile: Profile | null = p
      ? {
          ...(p as Profile),
          // Los administradores confirmados están exentos de verificaciones
          kyc_status: isUserAdmin ? "approved" : (p as Profile).kyc_status,
        }
      : uid
        ? {
            id: uid,
            full_name: "",
            phone: null,
            country: "HT",
            language: "es",
            kyc_status: isUserAdmin ? "approved" : "none",
          }
        : null;

    setProfile(effectiveProfile);
    setRoles(fetchedRoles);
    setLoading(false);
  };

  useEffect(() => {
    if (sessionLoading) return;
    if (!user) {
      setProfile(null);
      setRoles([]);
      setLoading(false);
      return;
    }
    void load(user.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, sessionLoading]);

  const email = user?.email?.toLowerCase().trim();
  const isMasterAdminEmail =
    email === "charlesagency4@gmail.com" ||
    user?.id === "cca63804-b4c1-4221-bbd3-82258545f228";

  const isUserAdmin = roles.includes("admin") || roles.includes("super_admin") || isMasterAdminEmail;

  return {
    user,
    profile,
    roles,
    isAdmin: isUserAdmin,
    isSuperAdmin: isMasterAdminEmail,
    isSuperAgent: roles.includes("super_agent") || isMasterAdminEmail,
    isAgent: roles.includes("agent") || roles.includes("super_agent") || isMasterAdminEmail,
    loading: loading || sessionLoading,
    reload: () => (user ? load(user.id) : Promise.resolve()),
  };
}
