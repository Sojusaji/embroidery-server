import { resolveOrderDistrict } from "../../scripts/pincodeService.js";

export const postalCodeLookup = (req, res, next) => {
    try {
        const { pincode } = req.body;
        const lookupData = resolveOrderDistrict({pincode});
        const { district, state } = lookupData ?? {};
        if (!district || !state) {
            return res.status(200).json({
                status: false,
                message: 'Data not found'
            })
        }
        return res.status(200).json({
            status: true,
            message: 'Data fetched successfully',
            data: {
                district,
                state
            }
        })
    } catch (error) {
        next(error);
    }

}