import User from "../../models/User.js";
import Order from "../../models/Order.js";

const calcGrowthPct = (currentVal, previousVal) => {
  if (previousVal === 0) {
    return currentVal > 0 ? 100 : 0;
  }
  return Number((((currentVal - previousVal) / previousVal) * 100).toFixed(1));
};

export const getOverview = async ({ topCustomersLimit = 10 } = {}) => {
  try {
    const now = new Date();
    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    const [totalUser, userMonthCounts, orderMonthFacetList, topCustomers] = await Promise.all([
      User.countDocuments(),

      // Users created this month vs last month
      User.aggregate([
        {
          $match: {
            createdAt: { $gte: lastMonthStart }
          }
        },
        {
          $facet: {
            thisMonth: [{ $match: { createdAt: { $gte: thisMonthStart } } }, { $count: "count" }],
            lastMonth: [
              { $match: { createdAt: { $gte: lastMonthStart, $lt: thisMonthStart } } },
              { $count: "count" }
            ]
          }
        }
      ]),

      // Orders & revenue this month vs last month
      Order.aggregate([
        {
          $match: {
            paymentStatus: "completed",
            orderStatus: { $nin: ["cancelled", "refunded"] },
            createdAt: { $gte: lastMonthStart }
          }
        },
        {
          $facet: {
            thisMonth: [
              { $match: { createdAt: { $gte: thisMonthStart } } },
              {
                $group: {
                  _id: null,
                  totalOrders: { $sum: 1 },
                  totalRevenue: { $sum: { $ifNull: ["$totalAmount", 0] } }
                }
              }
            ],
            lastMonth: [
              { $match: { createdAt: { $gte: lastMonthStart, $lt: thisMonthStart } } },
              {
                $group: {
                  _id: null,
                  totalOrders: { $sum: 1 },
                  totalRevenue: { $sum: { $ifNull: ["$totalAmount", 0] } }
                }
              }
            ]
          }
        }
      ]),

      // Top customers leaderboard
      Order.aggregate([
        {
          $match: {
            paymentStatus: "completed",
            orderStatus: { $nin: ["cancelled", "refunded"] },
            userId: { $ne: null }
          }
        },
        {
          $group: {
            _id: "$userId",
            totalOrders: { $sum: 1 },
            totalSpent: { $sum: { $ifNull: ["$totalAmount", 0] } },
            fallbackEmail: { $first: "$customerEmail" }
          }
        },
        {
          $sort: { totalSpent: -1, totalOrders: -1 }
        },
        {
          $limit: topCustomersLimit
        },
        {
          $lookup: {
            from: "users",
            localField: "_id",
            foreignField: "_id",
            as: "user"
          }
        },
        {
          $unwind: {
            path: "$user",
            preserveNullAndEmptyArrays: true
          }
        },
        {
          $project: {
            _id: 0,
            userId: "$_id",
            name: { $ifNull: ["$user.userName", "Customer"] },
            email: { $ifNull: ["$user.email", "$fallbackEmail"] },
            totalOrders: 1,
            totalSpent: { $round: ["$totalSpent", 2] },
            status: {
              $switch: {
                branches: [
                  { case: { $gte: ["$totalSpent", 3000] }, then: "Large Orders" },
                  { case: { $gte: ["$totalSpent", 1000] }, then: "Medium Orders" }
                ],
                default: "Small Orders"
              }
            }
          }
        }
      ])
    ]);

    const thisMonthUsers = userMonthCounts?.[0]?.thisMonth?.[0]?.count ?? 0;
    const lastMonthUsers = userMonthCounts?.[0]?.lastMonth?.[0]?.count ?? 0;

    const thisMonthOrdersDoc = orderMonthFacetList?.[0]?.thisMonth?.[0] || {
      totalOrders: 0,
      totalRevenue: 0
    };
    const lastMonthOrdersDoc = orderMonthFacetList?.[0]?.lastMonth?.[0] || {
      totalOrders: 0,
      totalRevenue: 0
    };

    const thisMonthAov =
      thisMonthOrdersDoc.totalOrders === 0
        ? 0
        : Number((thisMonthOrdersDoc.totalRevenue / thisMonthOrdersDoc.totalOrders).toFixed(2));

    const lastMonthAov =
      lastMonthOrdersDoc.totalOrders === 0
        ? 0
        : Number((lastMonthOrdersDoc.totalRevenue / lastMonthOrdersDoc.totalOrders).toFixed(2));

    return {
      totalUsers: totalUser ?? 0,
      usersGrowth: calcGrowthPct(thisMonthUsers, lastMonthUsers),
      totalOrders: thisMonthOrdersDoc.totalOrders,
      ordersGrowth: calcGrowthPct(thisMonthOrdersDoc.totalOrders, lastMonthOrdersDoc.totalOrders),
      totalRevenue: thisMonthOrdersDoc.totalRevenue,
      revenueGrowth: calcGrowthPct(thisMonthOrdersDoc.totalRevenue, lastMonthOrdersDoc.totalRevenue),
      averageOrderValue: thisMonthAov,
      aovGrowth: calcGrowthPct(thisMonthAov, lastMonthAov),
      topCustomers
    };
  } catch (error) {
    throw error;
  }
};

export const getOverviewController = async (req, res, next) => {
  try {
    const data = await getOverview({ topCustomersLimit: 10 });
    return res.status(200).json({
      status: true,
      message: "success",
      data
    });
  } catch (error) {
    return next(error);
  }
};