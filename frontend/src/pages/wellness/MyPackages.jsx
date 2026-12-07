import { useCallback, useContext, useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import PageHeader, { DashboardBackLink } from '../../components/PageHeader';
import { fetchApi } from '../../utils/api';
import { AuthContext } from '../../App';
import ActivePackagesTab from './services/ActivePackagesTab';
import usePackageCheckout from './services/usePackageCheckout';

export default function MyPackages() {
  const { tenant } = useContext(AuthContext) || {};
  const [packages, setPackages] = useState([]);
  const [loading, setLoading] = useState(true);

  const loadPackages = useCallback(() => {
    setLoading(true);
    fetchApi('/api/wellness/packages?mine=true')
      .then((response) => setPackages(Array.isArray(response?.packages) ? response.packages : []))
      .catch(() => setPackages([]))
      .finally(() => setLoading(false));
  }, []);

  const { buy, buyingId } = usePackageCheckout({
    onPurchased: loadPackages,
    clinicName: tenant?.name || 'Wellness',
  });

  useEffect(() => { loadPackages(); }, [loadPackages]);

  return (
    <div style={{ padding: '2rem', animation: 'fadeIn 0.5s ease-out' }}>
      <DashboardBackLink />
      <PageHeader
        icon={Package}
        title="My Packages"
        description="Review packages assigned to you and pay securely online."
      />

      <ActivePackagesTab
        packages={packages.filter((pkg) => pkg.ownedPlan)}
        loading={loading}
        readOnly
        onBuy={buy}
        buyingId={buyingId}
      />
    </div>
  );
}
