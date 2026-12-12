import { useQuery } from "@tanstack/react-query";
import { fetchUnreadCount } from "@/services/mail.service";

/** Owners and admins, or the "Manage Mail" permission. */
export const canManageMail = (user) =>
  ["owner", "admin"].includes(user?.role) || !!user?.permissions?.includes("manage_mail");

/** Unread messages in the info@ inbox (header badge). 0 while unknown. */
export const useUnreadMail = (enabled = true) => {
  const { data = 0 } = useQuery({
    queryKey: ["mail-unread"],
    queryFn: fetchUnreadCount,
    enabled,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: false,
  });
  return data;
};
