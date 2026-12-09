/** Fixed lists for 1.3 Site. */

export const INDIAN_STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh',
  'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry',
  'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand',
  'West Bengal',
] as const;

/**
 * Service zones, used for dispatch in Phase 2. This is the proposed list
 * from the spec (Phase 1, question 5); change it here once confirmed.
 */
export const ZONES = ['Dehradun', 'Rishikesh-Haridwar', 'Kumaon', 'Delhi NCR', 'Mumbai', 'Gujarat', 'Other'] as const;

export const PINCODE_RE = /^[1-9]\d{5}$/;

// India's bounding box: a point outside it is a typing mistake
export const LAT_RANGE = [6, 38] as const;
export const LNG_RANGE = [68, 98] as const;
export const GEOFENCE_RANGE = [50, 2000] as const;
export const GEOFENCE_DEFAULT = 200;
