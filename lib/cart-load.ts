import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase/firebaseClient";
import { ORDER_REQUESTS, visibleRequests, type CartRequest } from "@/lib/cart";

/** One number's cart as the /cart page shows it. Used by the cart API and to send the cart with the page itself. */
export async function loadCartRequests(mobile: string, admin: boolean): Promise<CartRequest[]> {
  const snap = await getDocs(query(collection(db, ORDER_REQUESTS), where("mobile", "==", `+977${mobile}`)));
  return visibleRequests(snap.docs.map(d => ({ id: d.id, data: d.data() })), admin);
}
