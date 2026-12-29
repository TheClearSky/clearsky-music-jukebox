/**
 * Well-known playback singers and composers of Indian film music, in one spelling each. A film song's title names the
 * actors beside the singers without saying who is who; this list tells them apart when the description does not, and
 * keeps "Shreya Ghosal", "K.K." and "Udit N" from becoming artists of their own.
 */
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export const SINGERS: ReadonlySet<string> = new Set(list(`
  Lata Mangeshkar, Asha Bhosle, Kishore Kumar, Mohammed Rafi, Mukesh, Manna Dey, Hemant Kumar, Geeta Dutt, Talat Mahmood,
  Mahendra Kapoor, Shamshad Begum, Suman Kalyanpur, Bhupinder Singh, Usha Mangeshkar, Usha Uthup, Suresh Wadkar,
  Kumar Sanu, Alka Yagnik, Udit Narayan, Sadhana Sargam, Kavita Krishnamurthy, Anuradha Paudwal, Abhijeet Bhattacharya,
  Sonu Nigam, S. P. Balasubrahmanyam, K. J. Yesudas, S. Janaki, K. S. Chithra, Hariharan, Vinod Rathod, Amit Kumar,
  Manhar Udhas, Pankaj Udhas, Jagjit Singh, Chitra Singh, Poornima, Babul Supriyo, Roop Kumar Rathod, Sukhwinder Singh,
  Kailash Kher, Shaan, KK, Lucky Ali, Adnan Sami, Altaf Raja, Mohammed Aziz, Shabbir Kumar, Anwar, Jaspinder Narula,
  Falguni Pathak, Daler Mehndi, Mika Singh, Shreya Ghoshal, Sunidhi Chauhan, Mahalaxmi Iyer, Alisha Chinai, Vasundhara Das,
  Richa Sharma, Rekha Bhardwaj, Bombay Jayashri, Hard Kaur, Shilpa Rao, Neeti Mohan, Monali Thakur, Palak Muchhal,
  Neha Kakkar, Tulsi Kumar, Jonita Gandhi, Harshdeep Kaur, Dhvani Bhanushali, Asees Kaur, Kanika Kapoor, Aastha Gill,
  Jasleen Royal, Sona Mohapatra, Shalmali Kholgade, Aditi Singh Sharma, Shweta Pandit, Neha Bhasin, Antara Mitra,
  Arijit Singh, Atif Aslam, Rahat Fateh Ali Khan, Nusrat Fateh Ali Khan, Mohit Chauhan, Javed Ali, Benny Dayal,
  Naresh Iyer, Armaan Malik, Jubin Nautiyal, Ankit Tiwari, Darshan Raval, Vishal Mishra, Yasser Desai, Sachet Tandon,
  Parampara Tandon, B Praak, Papon, Amit Mishra, Neeraj Shridhar, Shafqat Amanat Ali, Ash King, Nakash Aziz, Divya Kumar,
  Dev Negi, Tony Kakkar, Yo Yo Honey Singh, Badshah, Guru Randhawa, Diljit Dosanjh, Amrinder Gill, Satinder Sartaaj,
  Harrdy Sandhu, Jassie Gill, Akhil, Ammy Virk, Jazzy B, Sidhu Moose Wala, AP Dhillon, Maninder Buttar, Gajendra Verma,
  Mamta Sharma, Stebin Ben, Raj Barman, Anuv Jain, Prateek Kuhad, Ritviz, Anirudh Ravichander, Sid Sriram, Karthik,
  Vijay Prakash, Shankar Mahadevan, Himesh Reshammiya, Rashid Ali, Tochi Raina, Master Saleem, Labh Janjua,
  Susheela Raman, Raageshwari Loomba, Anupam Amod, Akull, Lehmber Hussainpuri, Suraj Jagan, Joi Barua, Zubeen Garg, Aditya Gadhvi
`));

export const COMPOSERS: ReadonlySet<string> = new Set(list(`
  A. R. Rahman, Pritam, R. D. Burman, S. D. Burman, Laxmikant-Pyarelal, Kalyanji-Anandji, Shankar-Jaikishan, O. P. Nayyar,
  Naushad, Madan Mohan, Ravi, Khayyam, Bappi Lahiri, Nadeem-Shravan, Anu Malik, Jatin-Lalit, Anand-Milind, Rajesh Roshan,
  Viju Shah, Dilip Sen-Sameer Sen, Aadesh Shrivastava, Himesh Reshammiya, Vishal-Shekhar, Shankar-Ehsaan-Loy,
  Salim-Sulaiman, Sajid-Wajid, Sachin-Jigar, Amit Trivedi, Ajay-Atul, Mithoon, Jeet Gannguli, Vishal Bhardwaj, Meet Bros,
  Tanishk Bagchi, Amaal Mallik, Rochak Kohli, Javed-Mohsin, Anirudh Ravichander, Ilaiyaraaja, Harris Jayaraj,
  Yuvan Shankar Raja, Devi Sri Prasad, G. V. Prakash Kumar, M. M. Keeravani, Sanjay Leela Bhansali, JAM8, Rajat Nagpal
`));

/** Film actors: named in most titles, never the singer (Kishore Kumar and Aamir Khan sang too: the credits decide). */
export const ACTORS: ReadonlySet<string> = new Set(list(`
  Amitabh Bachchan, Shah Rukh Khan, Salman Khan, Aamir Khan, Akshay Kumar, Ajay Devgn, Hrithik Roshan, Saif Ali Khan,
  Ranbir Kapoor, Ranveer Singh, Shahid Kapoor, Varun Dhawan, Sidharth Malhotra, Tiger Shroff, John Abraham, Emraan Hashmi,
  Abhishek Bachchan, Bobby Deol, Sunny Deol, Dharmendra, Rajesh Khanna, Rishi Kapoor, Dev Anand, Dilip Kumar, Raj Kapoor,
  Shammi Kapoor, Shashi Kapoor, Sanjay Dutt, Sunil Dutt, Suniel Shetty, Anil Kapoor, Jackie Shroff, Govinda, Vivek Oberoi,
  Arjun Rampal, Riteish Deshmukh, Rajkummar Rao, Ayushmann Khurrana, Sushant Singh Rajput, Kartik Aaryan, Vicky Kaushal,
  Aishwarya Rai, Kajol, Rani Mukerji, Preity Zinta, Madhuri Dixit, Karisma Kapoor, Kareena Kapoor, Katrina Kaif,
  Deepika Padukone, Priyanka Chopra, Anushka Sharma, Alia Bhatt, Shraddha Kapoor, Sonam Kapoor, Sonakshi Sinha,
  Jacqueline Fernandez, Kangana Ranaut, Kriti Sanon, Bipasha Basu, Lara Dutta, Sushmita Sen, Juhi Chawla, Sridevi, Rekha,
  Hema Malini, Zeenat Aman, Dimple Kapadia, Sharmila Tagore, Helen, Meena Kumari, Madhubala, Raveena Tandon, Shilpa Shetty,
  Manisha Koirala, Sonali Bendre, Twinkle Khanna, Tabu, Vidya Balan, Asin, Diana Penty, Nora Fatehi, Ileana D'Cruz
`));

/** Other spellings (letters only) -> the one above. */
const ALSO: Record<string, string> = {
  shreyaghosal: 'Shreya Ghoshal', shreyag: 'Shreya Ghoshal', uditn: 'Udit Narayan', udit: 'Udit Narayan', alkay: 'Alka Yagnik', abhijeet: 'Abhijeet Bhattacharya',
  mohdrafi: 'Mohammed Rafi', mohammadrafi: 'Mohammed Rafi', mohdaziz: 'Mohammed Aziz', kishorkumar: 'Kishore Kumar', ashabhonsle: 'Asha Bhosle', latadidi: 'Lata Mangeshkar',
  mahalakshmiiyer: 'Mahalaxmi Iyer', alishachinoy: 'Alisha Chinai', bombayjayashree: 'Bombay Jayashri', kavitakrishnamurti: 'Kavita Krishnamurthy', palakmuchchal: 'Palak Muchhal',
  tulsikumaar: 'Tulsi Kumar', himeshreshamiya: 'Himesh Reshammiya', himesh: 'Himesh Reshammiya', honeysingh: 'Yo Yo Honey Singh', mahalaxmiiyer: 'Mahalaxmi Iyer',
  spbalasubramaniam: 'S. P. Balasubrahmanyam', spbalasubramanyam: 'S. P. Balasubrahmanyam', neerajshreedhar: 'Neeraj Shridhar', jasleenkaurroyal: 'Jasleen Royal', jubinn: 'Jubin Nautiyal',
  ustadnusratfatehalikhan: 'Nusrat Fateh Ali Khan', ustadrahatfatehalikhan: 'Rahat Fateh Ali Khan', satindersartaj: 'Satinder Sartaaj', anirudh: 'Anirudh Ravichander', amaalmalik: 'Amaal Mallik',
  arrehman: 'A. R. Rahman', pritamchakraborty: 'Pritam', shankarehsaanandloy: 'Shankar-Ehsaan-Loy', sajidwajid: 'Sajid-Wajid', aadeshshrivastav: 'Aadesh Shrivastava', mmkreem: 'M. M. Keeravani',
  amitabbacchan: 'Amitabh Bachchan', shahrukhkhan: 'Shah Rukh Khan', ajaydevgan: 'Ajay Devgn', ranimukherjee: 'Rani Mukerji', kanganaranawat: 'Kangana Ranaut', kangnaranaut: 'Kangana Ranaut',
  किशोरकमार: 'Kishore Kumar', लतामगशकर: 'Lata Mangeshkar', महममदरफ: 'Mohammed Rafi',
};

const key = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const byKey = new Map([...ACTORS, ...COMPOSERS, ...SINGERS].map((n) => [key(n), n]));

/** The one spelling of a well-known name, or null. */
export const knownName = (s: string): string | null => byKey.get(key(s)) ?? ALSO[key(s)] ?? null;

/** Uploaders and title pieces that are companies, not people. */
const LABEL = /\b(t-?series|zee music|sony ?music|saregama|tips (?:official|music|punjabi)|yrf|yash raj|shemaroo|venus|ishtar|speed records|times music|universal music|eros now|goldmines|ultra (?:bollywood|music)|gaane|filmi|bollywood|desi music factory|desi melodies|ivy music|white hill|sagahits|sun (?:gemini|pictures|tv)|think music|aditya music|lahari|rajshri|pen (?:music|india)|vvc|vidhu vinod chopra|music company|one music originals|shree krishna international|filtr|coke studio)\b/i;
export const isMusicLabel = (s: string) => LABEL.test(s.replace(/vevo$/i, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')) || LABEL.test(s) || /^t-?series$/i.test(s.trim());
