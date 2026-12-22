/** Customer → Dashboard tab: the Customer 360° view. */
import { useParams } from 'react-router';
import { Dash360View } from '../../components/Dash360';

export function CustomerDashboard() {
  const { customerId } = useParams();
  return <Dash360View endpoint={`/customers/${customerId}/dashboard`} title="Customer 360° Dashboard" />;
}
