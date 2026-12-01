import { useContext } from "react";
import { useLocation } from "react-router-dom";
import RoleGuard from "./RoleGuard";
import { AuthContext } from "../appContexts";
import {
  genericRoleGuardProps,
  getGenericAccessForLocation,
} from "../utils/sidebarSearch";

export default function GenericAccessGuard({ path, children, message }) {
  const location = useLocation();
  const { tenant } = useContext(AuthContext);
  if (!path && tenant?.vertical && tenant.vertical !== "generic") return children;
  const resolvedPath = path || getGenericAccessForLocation(location.pathname)?.path;
  // Generic CRM's dashboard is the signed-in landing surface for every role.
  // Its widget layout is role-configured, so dashboard access itself must not
  // depend on a separate dashboards.read grant.
  if (resolvedPath === "/dashboard") return children;
  const guard = genericRoleGuardProps(resolvedPath);
  if (!guard.allow && !guard.requiredPermission) return children;
  // A permission grant is authoritative. Applying the legacy role allow-list
  // as a second check would reject a correctly configured custom role solely
  // because its legacy User.role is not ADMIN or MANAGER.
  if (guard.requiredPermission) {
    return (
      <RoleGuard requiredPermission={guard.requiredPermission} message={message}>
        {children}
      </RoleGuard>
    );
  }
  return (
    <RoleGuard {...guard} message={message}>
      {children}
    </RoleGuard>
  );
}
