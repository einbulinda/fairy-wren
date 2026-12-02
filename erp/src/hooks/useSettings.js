import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchSettings, updateSettings, fetchOwnerRecipients, sendOwnerTestEmail } from "@/services/settings.service";

export const useSettings = () => {
  return useQuery({
    queryKey: ["settings"],
    queryFn: fetchSettings,
    staleTime: 5 * 60 * 1000,
  });
};

export const useUpdateSettings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updateSettings,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
  });
};

export const useOwnerRecipients = (enabled = true) =>
  useQuery({
    queryKey: ["owner-recipients"],
    queryFn: fetchOwnerRecipients,
    enabled,
    staleTime: 60 * 1000,
  });

export const useSendOwnerTestEmail = () => useMutation({ mutationFn: sendOwnerTestEmail });
