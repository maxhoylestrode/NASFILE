import { Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { AppShell, PageHeader } from '../components/AppShell';
import { GetRackNas } from '../components/GetRackNas';

/**
 * Sidebar "Computers". Once a computer has signed in, the Computers
 * folder exists and this just opens it; before that, it's the place to
 * get the desktop app.
 */
export function ComputersPage() {
  const { data, isLoading } = useQuery({
    queryKey: ['computers-folder'],
    queryFn: () => api.getComputersFolder(),
    staleTime: 60_000,
  });
  if (data?.folderId) return <Navigate to={`/drive/${data.folderId}`} replace />;
  return (
    <AppShell crumbs={[{ label: 'Computers' }]}>
      <PageHeader title="Computers" description={isLoading ? 'Loading...' : 'No computers yet. Add one to back it up or sync folders with it.'} />
      {!isLoading && <GetRackNas />}
    </AppShell>
  );
}
