import { Navigate } from 'react-router-dom';
import RoleGuard from '../RoleGuard';
import { usePermissions } from '../../hooks/usePermissions';

/**
 * Keep the clinic package catalog and a user's assigned packages separate.
 * Older bookmarks may still point to /wellness/packages after a role was
 * changed to the narrower My Packages permission, so send that user to the
 * assigned-only page instead of leaving them on a locked catalog route.
 */
export default function PackageCatalogRoute({ children }) {
  const { hasPermission, isReady } = usePermissions();
  const canViewCatalog = isReady && hasPermission('wellness_packages', 'read');
  const canViewMyPackages = isReady && hasPermission('wellness_my_packages', 'read');

  if (isReady && !canViewCatalog && canViewMyPackages) {
    return <Navigate to="/wellness/my-packages" replace />;
  }

  return (
    <RoleGuard
      requiredPermission={{ module: 'wellness_packages', action: 'read' }}
      feature="Packages"
      lockedInPlace
    >
      {children}
    </RoleGuard>
  );
}
