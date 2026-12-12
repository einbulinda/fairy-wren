import { useQuery } from "@tanstack/react-query";
import { fetchUnreadCount } from "@/services/mail.service";

/** Unread messages in the info@ inbox (header badge). 0 while unknown. */
export const useUnreadMail = () => {
  const { data = 0 } = useQuery({
    queryKey: ["mail-unread"],
    queryFn: fetchUnreadCount,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: false,
  });
  return data;
};
