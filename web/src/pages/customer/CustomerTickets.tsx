/** Customer → Tickets tab. */
import { TicketList } from '../tickets/TicketList';
import { useCustomer } from './CustomerLayout';

export function CustomerTickets() {
  const { data } = useCustomer();
  return <TicketList customerId={data.customer.id} />;
}
